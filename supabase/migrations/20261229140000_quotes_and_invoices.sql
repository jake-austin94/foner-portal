-- Quotes, invoices and payments between foner's customers and THEIR customers.
-- Not to be confused with `billing`, which is what a business pays foner.
--
-- Off for everyone until clients.invoicing_enabled is set to true for a business.
-- The browser can only read these tables. Every write comes from the `quotes` and
-- `quotes-webhook` Edge Functions with the service role, so totals can't be tampered with.

alter table public.clients add column if not exists invoicing_enabled boolean not null default false;
-- Texts cost money, so foner turns them on per business.
alter table public.clients add column if not exists texts_enabled boolean not null default false;

-- How a business gets paid: its own Stripe account and/or its bank details.
create table public.payment_settings (
  client_id          uuid primary key references public.clients(id) on delete cascade,
  stripe_account_id  text unique,                    -- acct_..., owned by the business, not by foner
  cards_ready        boolean not null default false, -- Stripe says it can take cards
  bank_name          text check (length(bank_name) <= 80),
  sort_code          text check (sort_code ~ '^[0-9]{6}$'),
  account_number     text check (account_number ~ '^[0-9]{8}$'),
  updated_at         timestamptz not null default now()
);
alter table public.payment_settings enable row level security;
create policy payment_settings_select on public.payment_settings for select to authenticated
  using ((select private.can_see_client(client_id)));
create trigger payment_settings_touch before update on public.payment_settings
  for each row execute function private.touch_updated();

-- One per job: it starts as a quote and becomes the invoice.
create table public.job_docs (
  id               uuid primary key default gen_random_uuid(),
  client_id        uuid not null references public.clients(id) on delete cascade,
  job_id           uuid not null unique references public.jobs(id) on delete cascade,
  number           integer not null,
  token            text not null unique,             -- the private link; long and random
  status           text not null default 'sent' check (status in ('sent','accepted','declined','invoiced','paid')),
  lines            jsonb not null,                   -- [{ "d": "Roof clean", "p": 85000 }], prices in pence
  note             text not null default '' check (length(note) <= 1000),
  total            integer not null check (total > 0 and total <= 10000000),   -- pence
  deposit          integer not null default 0 check (deposit >= 0),            -- pence
  to_name          text,
  to_email         text not null,
  to_phone         text,
  sends            integer not null default 0,
  quote_sent_at    timestamptz,
  expires_on       date,
  accepted_at      timestamptz,
  declined_at      timestamptz,
  invoice_sent_at  timestamptz,
  due_on           date,
  paid_at          timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (client_id, number),
  check (deposit <= total)
);
alter table public.job_docs enable row level security;
create policy job_docs_select on public.job_docs for select to authenticated
  using ((select private.can_see_client(client_id)));
create trigger job_docs_touch before update on public.job_docs
  for each row execute function private.touch_updated();

-- Money received. What's owed is always worked out from these rows, never stored.
create table public.job_payments (
  id              uuid primary key default gen_random_uuid(),
  client_id       uuid not null references public.clients(id) on delete cascade,
  doc_id          uuid not null references public.job_docs(id) on delete cascade,
  amount          integer not null check (amount > 0),
  refunded        integer not null default 0 check (refunded >= 0 and refunded <= amount),
  method          text not null check (method in ('card','bank')),
  stripe_session  text unique,                       -- a repeated webhook can't add the same payment twice
  stripe_intent   text unique,
  created_at      timestamptz not null default now()
);
create index job_payments_doc on public.job_payments (doc_id);
alter table public.job_payments enable row level security;
create policy job_payments_select on public.job_payments for select to authenticated
  using ((select private.can_see_client(client_id)));

revoke insert, update, delete, truncate on public.payment_settings, public.job_docs, public.job_payments from anon, authenticated;
revoke select on public.payment_settings, public.job_docs, public.job_payments from anon;

-- Each business counts its own quotes from 1001, with no gaps or repeats. The job must be theirs.
create function private.job_docs_fill() returns trigger language plpgsql security definer set search_path to '' as $$
begin
  if not exists (select 1 from public.jobs j where j.id = new.job_id and j.client_id = new.client_id) then
    raise exception 'Job belongs to a different business';
  end if;
  perform pg_advisory_xact_lock(hashtext('job_docs:' || new.client_id::text));
  select coalesce(max(number), 1000) + 1 into new.number from public.job_docs where client_id = new.client_id;
  return new;
end $$;
create trigger job_docs_fill before insert on public.job_docs for each row execute function private.job_docs_fill();

-- Works out paid/unpaid from the payments. Called after any payment or refund.
create function public.job_doc_settle(p_doc uuid) returns public.job_docs language plpgsql security definer set search_path to '' as $$
declare d public.job_docs; got integer;
begin
  select * into d from public.job_docs where id = p_doc for update;
  if not found then raise exception 'No such quote'; end if;
  select coalesce(sum(amount - refunded), 0) into got from public.job_payments where doc_id = p_doc;
  if d.status = 'invoiced' and got >= d.total then
    update public.job_docs set status = 'paid', paid_at = now() where id = p_doc returning * into d;
  elsif d.status = 'paid' and got < d.total then
    update public.job_docs set status = 'invoiced', paid_at = null where id = p_doc returning * into d;
  end if;
  return d;
end $$;

-- Adds a payment once, however many times it is reported.
create function public.job_doc_pay(p_doc uuid, p_amount integer, p_method text, p_session text default null, p_intent text default null)
returns public.job_docs language plpgsql security definer set search_path to '' as $$
declare d public.job_docs; got integer; due integer;
begin
  select * into d from public.job_docs where id = p_doc for update;
  if not found then raise exception 'No such quote'; end if;
  if p_method = 'bank' then
    -- Ticked off by hand: it must be exactly what's due, so a double tap can't count twice.
    select coalesce(sum(amount - refunded), 0) into got from public.job_payments where doc_id = p_doc;
    due := case d.status when 'accepted' then d.deposit - got when 'invoiced' then d.total - got else 0 end;
    if due <= 0 or p_amount <> due then raise exception 'Nothing due for that amount'; end if;
  end if;
  insert into public.job_payments (client_id, doc_id, amount, method, stripe_session, stripe_intent)
  values (d.client_id, p_doc, p_amount, p_method, p_session, p_intent)
  on conflict do nothing;
  return public.job_doc_settle(p_doc);
end $$;

revoke execute on function public.job_doc_settle(uuid) from public, anon, authenticated;
revoke execute on function public.job_doc_pay(uuid, integer, text, text, text) from public, anon, authenticated;
grant execute on function public.job_doc_settle(uuid) to service_role;
grant execute on function public.job_doc_pay(uuid, integer, text, text, text) to service_role;
