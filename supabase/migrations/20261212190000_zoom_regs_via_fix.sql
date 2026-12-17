-- Zoom registrations → leads: lead_submissions.via only allows webhook / import / sheet, so ingest with 'webhook'
-- (the lead's source stays "Zoom registration"). Only the via argument changes.
do $$
declare d text;
begin
  select pg_get_functiondef('public.meeting_regs_save(uuid, jsonb, text)'::regprocedure) into d;
  execute replace(d, '''zoom'', false, null)', '''webhook'', false, null)');
  select pg_get_functiondef('public.event_regs_save(uuid, jsonb, text, text)'::regprocedure) into d;
  execute replace(d, '''zoom'', false, null)', '''webhook'', false, null)');
end $$;
