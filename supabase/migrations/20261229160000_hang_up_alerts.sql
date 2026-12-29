-- Hang-ups (kind 'silent') now notify the business too. The push function skips withheld numbers.
create or replace function private.calls_push()
 returns trigger
 language plpgsql
 security definer
 set search_path to ''
as $function$
begin
  if new.hidden_reason is null and new.started_at > now() - interval '30 minutes'
     and exists (select 1 from public.clients c where c.id = new.client_id and c.push_enabled and c.active) then
    perform private.push_post(jsonb_build_object('action','call','call_id',new.id));
  end if;
  return new;
exception when others then
  return new; -- never lose a call because a notification failed
end $function$;
