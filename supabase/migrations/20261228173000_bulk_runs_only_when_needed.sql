-- "Send as bulk": per-person runs are made only when the workflow has a message a campaign can't carry
-- (other variables than name / first name / phone, or not to the lead). A workflow whose every message goes as a
-- campaign gets no per-person runs, as before (20261228170000 made them for every bulk workflow: 30k runs for Pride's
-- "AI Session At 2 PM – reminders", which clogged the runner). Adds a function; no data is changed.
create or replace function private.bulk_needs_runs(p_nodes jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select exists (
    select 1
      from jsonb_array_elements(coalesce(p_nodes, '[]'::jsonb)) n
      cross join lateral jsonb_array_elements(coalesce(n.value -> 'data' -> 'rows', '[]'::jsonb)) r
     where n.value ->> 'type' = 'bulk_whatsapp'
       and coalesce(r ->> 'template', '') <> ''
       and (coalesce(r ->> 'to', 'lead') <> 'lead'
            or exists (select 1 from jsonb_each_text(coalesce(r -> 'params', '{}'::jsonb)) k
                         cross join lateral regexp_matches(k.value, '\{\{([^}]*)\}\}', 'g') m
                        where m[1] not in ('name', 'lead_name', 'full_name', 'first_name', 'phone'))))
$$;

do $$
declare d text; n text;
begin
  d := pg_get_functiondef('private.start_webinar_workflows'::regproc);
  n := replace(d, $x$     and w.trigger_type in ('before_event', 'after_event')
$x$, $x$     and w.trigger_type in ('before_event', 'after_event')
     and not (w.trigger_type = 'before_event' and t.mode = 'bulk' and not private.bulk_needs_runs(w.nodes))
$x$);
  if n = d then raise exception 'start_webinar_workflows: registrations part not found'; end if;
  d := n;
  n := replace(d, $x$   where w.is_active and w.archived_at is null and w.trigger_type = 'before_event'
$x$, $x$   where w.is_active and w.archived_at is null and w.trigger_type = 'before_event'
     and not (exists (select 1 from jsonb_array_elements(w.nodes) t where t ->> 'id' = 'trigger' and t -> 'data' ->> 'send_mode' = 'bulk')
              and not private.bulk_needs_runs(w.nodes))
$x$);
  if n = d then raise exception 'start_webinar_workflows: CSV part not found'; end if;
  execute n;
end $$;
