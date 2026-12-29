-- Worker logins: a cleaner's staff can sign in and see only the bookings they've been given.
-- Off for everyone until clients.team_enabled is set.
--
-- Workers are deliberately NOT in client_members, so can_see_client() is false for them and every
-- existing table stays closed. All they can reach is the three worker_* functions at the bottom.

alter table public.clients add column if not exists team_enabled boolean not null default false;

create table public.workers (
  id                 uuid primary key default gen_random_uuid(),
  client_id          uuid not null references public.clients(id) on delete cascade,
  name               text not null check (length(name) between 1 and 60),
  email              text not null check (email = lower(email) and length(email) <= 200),
  active             boolean not null default true,
  joined_at          timestamptz,
  invite_hash        text unique,          -- SHA-256 of the emailed link's token; the token itself is never kept
  invite_expires_at  timestamptz,
  invites            integer not null default 0,
  created_at         timestamptz not null default now()
);
create unique index workers_one_login on public.workers (email) where active;
create index workers_client on public.workers (client_id);
alter table public.workers enable row level security;
create policy workers_select on public.workers for select to authenticated
  using ((select private.can_see_client(client_id)));
-- Owners read the list (never the invite hash). The `team` function does every change.
revoke all on public.workers from anon, authenticated;
grant select (id, client_id, name, email, active, joined_at, invite_expires_at, created_at) on public.workers to authenticated;
grant all on public.workers to service_role;

alter table public.events add column if not exists worker_id uuid references public.workers(id) on delete set null;
alter table public.events add column if not exists worker_note text check (length(worker_note) <= 1000);
create index events_worker on public.events (worker_id, starts_at) where worker_id is not null;

create function private.events_worker_check() returns trigger language plpgsql security definer set search_path to '' as $$
begin
  if new.kind = 'callback' then new.worker_id := null; end if; -- call-backs can show prices, so they stay with the owner
  if new.worker_id is not null and (tg_op = 'INSERT' or new.worker_id is distinct from old.worker_id or new.client_id is distinct from old.client_id)
     and not exists (select 1 from public.workers w where w.id = new.worker_id and w.client_id = new.client_id and w.active) then
    raise exception 'That worker isn''t on this business''s team';
  end if;
  if tg_op = 'UPDATE' and new.worker_id is distinct from old.worker_id then new.worker_note := null; end if;
  return new;
end $$;
create trigger events_worker_check before insert or update on public.events for each row execute function private.events_worker_check();

-- Removing a worker hands their unfinished work back to the owner in the same step.
create function private.workers_removed() returns trigger language plpgsql security definer set search_path to '' as $$
begin
  if old.active and not new.active then
    update public.events set worker_id = null where worker_id = new.id and not done;
  end if;
  return new;
end $$;
create trigger workers_removed after update of active on public.workers for each row execute function private.workers_removed();

-- The signed-in worker, or nothing. Checked on every call, so removing someone cuts them off at once.
create function private.my_worker() returns public.workers language sql stable security definer set search_path to '' as $$
  select w.* from public.workers w join public.clients c on c.id = w.client_id
  where w.email = private.current_email() and w.active and w.joined_at is not null and c.team_enabled and c.active
$$;
revoke execute on function private.my_worker() from public, anon, authenticated;

create function public.worker_me() returns jsonb language sql stable security definer set search_path to '' as $$
  select jsonb_build_object('name', w.name, 'business', c.business_name)
  from private.my_worker() w join public.clients c on c.id = w.client_id
$$;

-- Only what someone needs to turn up and do the work. No prices, job notes, email addresses or other people's work.
create function public.worker_diary(p_from date, p_to date) returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare w public.workers; today date := (now() at time zone 'Europe/London')::date;
begin
  select * into w from private.my_worker();
  if w.id is null then raise exception 'Not a worker' using errcode = '42501'; end if;
  p_from := greatest(p_from, today - 31);
  if p_to - p_from > 62 then raise exception 'Ask for two months at most'; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object(
      'id', e.id, 'kind', e.kind, 'title', e.title, 'starts_at', e.starts_at, 'ends_at', e.ends_at, 'all_day', e.all_day,
      'notes', e.notes, 'done', e.done, 'worker_note', e.worker_note, 'service', j.service,
      'customer', cu.name, 'phone', cu.phone, 'address', coalesce(e.address, j.address, cu.address)) order by e.starts_at), '[]'::jsonb)
    from public.events e
    left join public.jobs j on j.id = e.job_id
    left join public.customers cu on cu.id = e.customer_id
    where e.worker_id = w.id
      and e.starts_at < ((p_to + 1)::timestamp at time zone 'Europe/London')
      and coalesce(e.ends_at, e.starts_at) >= (p_from::timestamp at time zone 'Europe/London'));
end $$;

create function public.worker_update(p_event uuid, p_done boolean default null, p_note text default null) returns void language plpgsql security definer set search_path to '' as $$
declare w public.workers;
begin
  select * into w from private.my_worker();
  if w.id is null then raise exception 'Not a worker' using errcode = '42501'; end if;
  update public.events set done = coalesce(p_done, done),
    worker_note = case when p_note is null then worker_note else nullif(left(trim(p_note), 1000), '') end
  where id = p_event and worker_id = w.id;
  if not found then raise exception 'This booking has moved to someone else'; end if;
end $$;

-- For the `team` function: is this email already a foner login, and is it an owner's or admin's?
create function public.team_email_check(p_email text) returns jsonb language sql stable security definer set search_path to '' as $$
  select jsonb_build_object(
    'user_id', (select u.id from auth.users u where lower(u.email) = lower(p_email) limit 1),
    'owner', exists (select 1 from public.client_members m where lower(m.email) = lower(p_email))
          or exists (select 1 from public.admins a where lower(a.email) = lower(p_email)))
$$;

revoke execute on function public.worker_me(), public.worker_diary(date, date), public.worker_update(uuid, boolean, text), public.team_email_check(text) from public, anon, authenticated;
grant execute on function public.worker_me(), public.worker_diary(date, date), public.worker_update(uuid, boolean, text) to authenticated;
grant execute on function public.team_email_check(text) to service_role;
