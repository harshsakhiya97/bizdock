-- "Send as bulk" (before-webinar reminders) no longer drops anyone's reminder:
--  * a message goes as a campaign only if a campaign can carry it (to the lead, variables only name / first name / phone);
--    any other message (e.g. the lead's own joining link) is sent by each person's run, as without bulk
--  * per-person runs are made again for a bulk workflow and no longer stopped: each run skips the messages its person got
--    in a campaign and sends the others itself (also to someone who registered after a campaign went)
-- Runs stopped earlier are left as they are. No data is changed or deleted.
do $$
declare d text; n text;
begin
  d := pg_get_functiondef('private.webinar_bulk_tick'::regproc);
  n := replace(d, $x$    update public.workflow_runs set status = 'stopped', error = 'Send as bulk: the messages go as campaigns.', updated_at = now()
     where workflow_id = w.id and status in ('queued', 'waiting') and not is_test;
$x$, '');
  if n = d then raise exception 'webinar_bulk_tick: stop of runs not found'; end if;
  d := n;
  n := replace(d, $x$continue when coalesce(r ->> 'template', '') = '' or coalesce(r ->> 'to', 'lead') <> 'lead';$x$,
$x$continue when coalesce(r ->> 'template', '') = '' or coalesce(r ->> 'to', 'lead') <> 'lead';
          -- other variables (e.g. the lead's own joining link): each person's run sends it
          continue when exists (select 1 from jsonb_each_text(coalesce(r -> 'params', '{}'::jsonb)) k
                                 cross join lateral regexp_matches(k.value, '\{\{([^}]*)\}\}', 'g') m
                                where m[1] not in ('name', 'lead_name', 'full_name', 'first_name', 'phone'));$x$);
  if n = d then raise exception 'webinar_bulk_tick: row filter not found'; end if;
  execute n;

  d := pg_get_functiondef('private.start_webinar_workflows'::regproc);
  n := replace(d, $x$and not (w.trigger_type = 'before_event' and t.mode = 'bulk')$x$, '');
  if n = d then raise exception 'start_webinar_workflows: bulk exclusion (registrations) not found'; end if;
  d := n;
  n := replace(d, $x$and not exists (select 1 from jsonb_array_elements(w.nodes) t where t ->> 'id' = 'trigger' and t -> 'data' ->> 'send_mode' = 'bulk')$x$, '');
  if n = d then raise exception 'start_webinar_workflows: bulk exclusion (CSV) not found'; end if;
  execute n;
end $$;
