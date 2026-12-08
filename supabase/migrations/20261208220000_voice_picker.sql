-- Voice picker (8 Dec 2026). Applied to the foner project as "voice_picker".
-- Samples live in the public Storage bucket `voice-samples` (<key>.mp3).
alter table public.clients add column if not exists chosen_voice text;
alter table public.change_requests drop constraint if exists change_requests_kind_check;
alter table public.change_requests add constraint change_requests_kind_check
  check (kind = any (array['business_details','agent_behaviour','voice']));
-- public.choose_voice(p_client_id uuid, p_voice text): security definer, checks private.can_see_client,
-- validates the voice key against a fixed list, saves clients.chosen_voice and files a 'voice'
-- change request (which fires the existing n8n email alert with the ElevenLabs voice_id).
-- See the Supabase migration history for the full function body.
