-- Forms the website catches as spam (or sends back as invalid) must not count as "forms sent".
-- The form workflow and the site's own tracking both set web_visits.converted without looking at the
-- form's status, in either order. A visit with no forms on record keeps whatever the site reports.
create or replace function private.web_enquiry_sets_converted()
 returns trigger
 language plpgsql
 security definer
 set search_path to ''
as $function$
begin
  update public.web_visits v
     set converted = exists (select 1 from public.web_enquiries e where e.visit_id = v.id and e.status = 'ok')
   where v.id = new.visit_id;
  return null;
exception when others then
  return null; -- never lose an enquiry because counting it failed
end $function$;

create or replace function private.web_visit_converted_check()
 returns trigger
 language plpgsql
 security definer
 set search_path to ''
as $function$
begin
  if exists (select 1 from public.web_enquiries e where e.visit_id = new.id)
     and not exists (select 1 from public.web_enquiries e where e.visit_id = new.id and e.status = 'ok') then
    new.converted := false;
  end if;
  return new;
end $function$;

revoke all on function private.web_enquiry_sets_converted() from public, anon, authenticated;
revoke all on function private.web_visit_converted_check() from public, anon, authenticated;

create trigger web_enquiries_converted after insert on public.web_enquiries
  for each row when (new.visit_id is not null)
  execute function private.web_enquiry_sets_converted();

create trigger web_visits_converted_check before update of converted on public.web_visits
  for each row when (new.converted and not old.converted)
  execute function private.web_visit_converted_check();

-- Correct visits already counted by a spam form.
update public.web_visits v set converted = false
 where v.converted
   and exists (select 1 from public.web_enquiries e where e.visit_id = v.id)
   and not exists (select 1 from public.web_enquiries e where e.visit_id = v.id and e.status = 'ok');
