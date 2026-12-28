-- "Send as bulk": a campaign now carries every message of a Bulk WhatsApp step right after the trigger, whatever its
-- variables (the lead's fields, the webinar date's values, the lead's own joining link), filled for each person.
--  * only the name / first name / phone: filled here, as before
--  * other variables: the campaign is made held back (scheduled_at in 2100, audience.fill = true) and workflow-runner
--    fills each person's values the way their own run would, then lets it go at its time
--  * a Bulk WhatsApp step after other steps (e.g. Generate link) needs each person's own run, so per-person runs are made
-- Adds functions; no data is changed or deleted.

-- the recipients' values, set by workflow-runner (service role only)
create or replace function public.wa_campaign_set_params(p_campaign uuid, p_rows jsonb) returns int
language plpgsql security definer set search_path = '' as $$
declare v_n int;
begin
  update public.wa_campaign_recipients r set params = coalesce(x.value -> 'params', '{}'::jsonb)
    from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) x
   where r.campaign_id = p_campaign and r.id = (x.value ->> 'id')::uuid;
  get diagnostics v_n = row_count;
  return v_n;
end $$;
revoke all on function public.wa_campaign_set_params(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.wa_campaign_set_params(uuid, jsonb) to service_role;

-- a bulk workflow needs per-person runs when a message can't go as a campaign: a Bulk WhatsApp step not right after the
-- trigger, or a message not to the lead
create or replace function private.bulk_needs_runs(p_nodes jsonb, p_edges jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select exists (
    select 1
      from jsonb_array_elements(coalesce(p_nodes, '[]'::jsonb)) n
      cross join lateral jsonb_array_elements(coalesce(n.value -> 'data' -> 'rows', '[]'::jsonb)) r
     where n.value ->> 'type' = 'bulk_whatsapp'
       and coalesce(r ->> 'template', '') <> ''
       and (coalesce(r ->> 'to', 'lead') <> 'lead'
            or not exists (select 1 from jsonb_array_elements(coalesce(p_edges, '[]'::jsonb)) ed
                            where ed ->> 'source' = 'trigger' and ed ->> 'target' = n.value ->> 'id')))
$$;

do $$
declare d text; n text;
begin
  d := pg_get_functiondef('private.start_webinar_workflows'::regproc);
  n := replace(d, 'private.bulk_needs_runs(w.nodes)', 'private.bulk_needs_runs(w.nodes, w.edges)');
  if n = d then raise exception 'start_webinar_workflows: bulk_needs_runs not found'; end if;
  execute n;
end $$;

create or replace function private.webinar_bulk_tick() returns jsonb
language plpgsql security definer set search_path = '' as $function$
declare w record; e record; b record; r jsonb; v_start timestamptz; v_due timestamptz; v_min numeric; v_c uuid; v_n int; made int := 0;
        v_simple boolean;
begin
  for w in
    select wf.id, wf.tenant_id, wf.name, wf.webinar_id, wf.nodes, wf.edges
      from public.workflows wf
     where wf.is_active and wf.archived_at is null and wf.trigger_type = 'before_event' and wf.webinar_id is not null
       and exists (select 1 from jsonb_array_elements(wf.nodes) t where t ->> 'id' = 'trigger' and t -> 'data' ->> 'send_mode' = 'bulk')
  loop
    for b in select n.value as node from jsonb_array_elements(w.nodes) n where n.value ->> 'type' = 'bulk_whatsapp' loop
      -- a Bulk WhatsApp step after other steps: each person's run sends its messages
      continue when not exists (select 1 from jsonb_array_elements(coalesce(w.edges, '[]'::jsonb)) ed
                                 where ed ->> 'source' = 'trigger' and ed ->> 'target' = b.node ->> 'id');
      for e in
        select ev.* from public.events ev
         where ev.webinar_id = w.webinar_id and not coalesce(ev.is_cancelled, false)
           and ((ev.event_date + ev.start_time) at time zone 'Asia/Kolkata') between now() - interval '1 day' and now() + interval '8 days'
      loop
        v_start := (e.event_date + e.start_time) at time zone 'Asia/Kolkata';
        for r in select * from jsonb_array_elements(coalesce(b.node -> 'data' -> 'rows', '[]'::jsonb)) loop
          continue when coalesce(r ->> 'template', '') = '' or coalesce(r ->> 'to', 'lead') <> 'lead';
          v_min := coalesce(nullif(r ->> 'amount', '')::numeric, 0)
                   * case r ->> 'unit' when 'weeks' then 10080 when 'days' then 1440 when 'hours' then 60 else 1 end;
          v_due := v_start + make_interval(mins => (case when coalesce(r ->> 'dir', 'before') = 'before' then -v_min else v_min end)::int);
          continue when v_due > now() + interval '10 minutes';
          continue when exists (select 1 from public.webinar_bulk_sends s where s.workflow_id = w.id and s.event_id = e.id and s.row_id = r ->> 'id');
          if v_due < now() - interval '15 minutes' then
            insert into public.webinar_bulk_sends (tenant_id, workflow_id, event_id, row_id, due_at, note)
            values (w.tenant_id, w.id, e.id, r ->> 'id', v_due, 'Time had already passed: not sent.');
            continue;
          end if;
          -- only the name / first name / phone: filled here; anything else: workflow-runner fills each person's values
          v_simple := not exists (select 1 from jsonb_each_text(coalesce(r -> 'params', '{}'::jsonb)) k
                                   cross join lateral regexp_matches(k.value, '\{\{([^}]*)\}\}', 'g') m
                                  where m[1] not in ('name', 'lead_name', 'full_name', 'first_name', 'phone'));

          insert into public.wa_campaigns (tenant_id, name, template, template_language, template_body, audience, status, scheduled_at, account_id)
          values (w.tenant_id, left(w.name || ' · ' || (r ->> 'template') || ' · ' || to_char(e.event_date, 'DD Mon'), 120),
                  r ->> 'template', nullif(r ->> 'template_language', ''), nullif(r ->> 'template_body', ''),
                  jsonb_build_object('kind', 'workflow', 'workflow_id', w.id, 'event_id', e.id, 'row_id', r ->> 'id', 'fill', not v_simple, 'due', v_due),
                  'scheduled', case when v_simple then greatest(v_due, now()) else '2100-01-01'::timestamptz end,
                  nullif(b.node -> 'data' ->> 'wa_account', '')::uuid)
          returning id into v_c;

          insert into public.wa_campaign_recipients (campaign_id, tenant_id, phone, name, lead_id, params)
          select v_c, w.tenant_id, p.phone, p.name, p.lead_id,
                 case when v_simple then
                 coalesce((select jsonb_object_agg(k.key,
                            regexp_replace(
                              replace(replace(replace(replace(replace(k.value, '{{name}}', p.name), '{{lead_name}}', p.name), '{{full_name}}', p.name),
                                      '{{first_name}}', split_part(p.name, ' ', 1)), '{{phone}}', p.phone),
                              '\{\{[^}]*\}\}', '', 'g'))
                             from jsonb_each_text(coalesce(r -> 'params', '{}'::jsonb)) k
                            where k.key ~ '^\d+$'), '{}'::jsonb)
                 else '{}'::jsonb end
            from (
              select distinct on (right(regexp_replace(x.phone, '\D', '', 'g'), 10)) x.lead_id, x.name, x.phone
                from (
                  select l.id lead_id, coalesce(nullif(trim(concat_ws(' ', l.first_name, l.last_name)), ''), 'there') name,
                         coalesce(nullif(l.whatsapp, ''), l.phone) phone, 1 pri
                    from public.webinar_registrations g join public.leads l on l.id = g.lead_id
                   where g.event_id = e.id and g.moved_to_event is null and not l.is_archived
                  union all
                  select a.lead_id, coalesce(nullif(trim(concat_ws(' ', l.first_name, l.last_name)), ''), nullif(a.name, ''), 'there'),
                         coalesce(nullif(l.whatsapp, ''), nullif(l.phone, ''), a.phone), 2
                    from public.webinar_audience_people a left join public.leads l on l.id = a.lead_id
                   where a.webinar_id = w.webinar_id and (a.event_id is null or a.event_id = e.id)
                     and (l.id is null or not l.is_archived)
                  union all
                  select l.id, coalesce(nullif(trim(concat_ws(' ', l.first_name, l.last_name)), ''), 'there'),
                         coalesce(nullif(l.whatsapp, ''), l.phone), 3
                    from public.webinars wb
                    join public.purchases pu on pu.tenant_id = wb.tenant_id and pu.status = 'active' and pu.product_id = any (wb.audience_courses)
                    join public.leads l on l.id = pu.lead_id
                   where wb.id = w.webinar_id and wb.audience = 'courses' and not coalesce(wb.needs_registration, true)
                     and not l.is_archived
                     and not exists (select 1 from public.purchases x where x.tenant_id = wb.tenant_id and x.lead_id = l.id and x.status = 'active'
                                      and x.product_id = any (coalesce(wb.audience_exclude_courses, '{}')))
                ) x
               where length(regexp_replace(coalesce(x.phone, ''), '\D', '', 'g')) >= 10
               order by right(regexp_replace(x.phone, '\D', '', 'g'), 10), x.pri
            ) p;
          get diagnostics v_n = row_count;
          update public.wa_campaigns set total = v_n where id = v_c;
          insert into public.webinar_bulk_sends (tenant_id, workflow_id, event_id, row_id, due_at, campaign_id, recipients)
          values (w.tenant_id, w.id, e.id, r ->> 'id', v_due, v_c, v_n);
          made := made + 1;
        end loop;
      end loop;
    end loop;
  end loop;
  return jsonb_build_object('campaigns', made);
end $function$;
