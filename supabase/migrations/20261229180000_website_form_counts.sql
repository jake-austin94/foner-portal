-- A website form lives in web_enquiries, with a copy in calls (conversation_id 'web_<enquiry id>').
-- "Forms sent" counts web_visits.converted. The app only changes the calls copy, so carry a delete,
-- a "test"/"spam" mark or an Undo through to the form and its visit.
create or replace function private.calls_sync_web_enquiry()
 returns trigger
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare v_visit uuid;
begin
  if tg_op = 'DELETE' then
    -- Only someone deleting in the app. The two-year clear-out has no signed-in user and
    -- must not take old forms out of past website numbers.
    if auth.uid() is null then return null; end if;
    delete from public.web_enquiries e where 'web_' || e.id = old.conversation_id returning e.visit_id into v_visit;
  else
    update public.web_enquiries e set status = coalesce(new.hidden_reason, 'ok')
     where 'web_' || e.id = new.conversation_id returning e.visit_id into v_visit;
  end if;

  if v_visit is not null then
    update public.web_visits v
       set converted = exists (select 1 from public.web_enquiries e where e.visit_id = v.id and e.status = 'ok')
     where v.id = v_visit;
  end if;
  return null;
end $function$;

revoke all on function private.calls_sync_web_enquiry() from public, anon, authenticated;

drop trigger if exists calls_web_enquiry_deleted on public.calls;
create trigger calls_web_enquiry_deleted after delete on public.calls
  for each row when (old.conversation_id like 'web\_%')
  execute function private.calls_sync_web_enquiry();

drop trigger if exists calls_web_enquiry_hidden on public.calls;
create trigger calls_web_enquiry_hidden after update of hidden_reason on public.calls
  for each row when (new.conversation_id like 'web\_%' and new.hidden_reason is distinct from old.hidden_reason)
  execute function private.calls_sync_web_enquiry();
