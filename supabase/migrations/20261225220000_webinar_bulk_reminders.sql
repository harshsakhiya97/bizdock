-- Before a webinar starts → "Send as bulk": each message of the Bulk WhatsApp step goes out as ONE campaign to everyone
-- of that date (the webinar's saved list + the people registered for the date), sent in bulk (HelloRix 500 a call),
-- instead of a run per person. The campaign is made ~10 minutes before the message's time and scheduled for it;
-- it shows in WhatsApp → Campaigns (sent / delivered / read). A message whose time had already passed is not sent.
-- Variables: {{name}} / {{lead_name}} / {{full_name}}, {{first_name}}, {{phone}}; others are left empty.
-- Turned on by the trigger's send_mode = 'bulk'. Only adds rows; per-person runs of such a workflow are stopped, never deleted.
create table if not exists public.webinar_bulk_sends (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id),
  workflow_id uuid not null references public.workflows(id),
  event_id uuid not null references public.events(id),
  row_id text not null,
  due_at timestamptz not null,
  campaign_id uuid references public.wa_campaigns(id),
  recipients int not null default 0,
  note text,
  created_at timestamptz not null default now(),
  unique (workflow_id, event_id, row_id)
);
alter table public.webinar_bulk_sends enable row level security;
drop policy if exists "members read" on public.webinar_bulk_sends;
create policy "members read" on public.webinar_bulk_sends for select to authenticated using (private.is_member(tenant_id));

create or replace function private.webinar_bulk_tick() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare w record; e record; b record; r jsonb; v_start timestamptz; v_due timestamptz; v_min numeric; v_c uuid; v_n int; made int := 0;
begin
  for w in
    select wf.id, wf.tenant_id, wf.name, wf.webinar_id, wf.nodes
      from public.workflows wf
     where wf.is_active and wf.archived_at is null and wf.trigger_type = 'before_event' and wf.webinar_id is not null
       and exists (select 1 from jsonb_array_elements(wf.nodes) t where t ->> 'id' = 'trigger' and t -> 'data' ->> 'send_mode' = 'bulk')
  loop
    -- the per-person runs of a bulk workflow are stopped (kept, not deleted)
    update public.workflow_runs set status = 'stopped', error = 'Send as bulk: the messages go as campaigns.', updated_at = now()
     where workflow_id = w.id and status in ('queued', 'waiting') and not is_test;

    for b in select n.value as node from jsonb_array_elements(w.nodes) n where n.value ->> 'type' = 'bulk_whatsapp' loop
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
          -- made 10 minutes ahead; a time already gone (more than 15 minutes) is skipped
          continue when v_due > now() + interval '10 minutes';
          continue when exists (select 1 from public.webinar_bulk_sends s where s.workflow_id = w.id and s.event_id = e.id and s.row_id = r ->> 'id');
          if v_due < now() - interval '15 minutes' then
            insert into public.webinar_bulk_sends (tenant_id, workflow_id, event_id, row_id, due_at, note)
            values (w.tenant_id, w.id, e.id, r ->> 'id', v_due, 'Time had already passed: not sent.');
            continue;
          end if;

          insert into public.wa_campaigns (tenant_id, name, template, template_language, template_body, audience, status, scheduled_at, account_id)
          values (w.tenant_id, left(w.name || ' · ' || (r ->> 'template') || ' · ' || to_char(e.event_date, 'DD Mon'), 120),
                  r ->> 'template', nullif(r ->> 'template_language', ''), nullif(r ->> 'template_body', ''),
                  jsonb_build_object('kind', 'workflow', 'workflow_id', w.id, 'event_id', e.id, 'row_id', r ->> 'id'),
                  'scheduled', greatest(v_due, now()), nullif(b.node -> 'data' ->> 'wa_account', '')::uuid)
          returning id into v_c;

          insert into public.wa_campaign_recipients (campaign_id, tenant_id, phone, name, lead_id, params)
          select v_c, w.tenant_id, p.phone, p.name, p.lead_id,
                 coalesce((select jsonb_object_agg(k.key,
                            regexp_replace(
                              replace(replace(replace(replace(replace(k.value, '{{name}}', p.name), '{{lead_name}}', p.name), '{{full_name}}', p.name),
                                      '{{first_name}}', split_part(p.name, ' ', 1)), '{{phone}}', p.phone),
                              '\{\{[^}]*\}\}', '', 'g'))
                             from jsonb_each_text(coalesce(r -> 'params', '{}'::jsonb)) k
                            where k.key ~ '^\d+$'), '{}'::jsonb)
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
end $$;

-- per-person runs are not made for a bulk workflow
create or replace function private.start_webinar_workflows() returns void
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.workflow_runs (tenant_id, workflow_id, lead_id, event_id)
  select w.tenant_id, w.id, r.lead_id, e.id
    from public.workflows w
    cross join lateral (
      select coalesce(nullif(n.value -> 'data' ->> 'amount', '')::numeric, 0)
             * case n.value -> 'data' ->> 'unit' when 'days' then 1440 when 'hours' then 60 else 1 end as mins,
             case when jsonb_typeof(n.value -> 'data' -> 'categories') = 'array' then n.value -> 'data' -> 'categories' else '[]'::jsonb end as cats,
             coalesce(n.value -> 'data' ->> 'send_mode', '') as mode
        from jsonb_array_elements(w.nodes) n where n.value ->> 'id' = 'trigger' limit 1) t
    join public.events e on e.webinar_id = w.webinar_id and not e.is_cancelled
    join public.webinar_registrations r on r.event_id = e.id and r.moved_to_event is null
   where w.is_active and w.archived_at is null and w.webinar_id is not null
     and w.trigger_type in ('before_event', 'after_event')
     and not (w.trigger_type = 'before_event' and t.mode = 'bulk')
     and case when w.trigger_type = 'before_event' then
            ((e.event_date + e.start_time) at time zone 'Asia/Kolkata') > now()
          else
            ((e.event_date + coalesce(e.end_time, e.start_time)) at time zone 'Asia/Kolkata') + make_interval(mins => t.mins::int) <= now()
            and ((e.event_date + coalesce(e.end_time, e.start_time)) at time zone 'Asia/Kolkata') + make_interval(mins => t.mins::int) > now() - interval '1 day'
            and (jsonb_array_length(t.cats) = 0 or (r.categorized_at is not null and t.cats ? coalesce(r.category, '')))
          end
  on conflict (workflow_id, lead_id, event_id) where event_id is not null and not is_test do nothing;

  insert into public.workflow_runs (tenant_id, workflow_id, lead_id, event_id)
  select distinct w.tenant_id, w.id, p.lead_id, e.id
    from public.workflows w
    join public.webinars wb on wb.id = w.webinar_id and wb.audience = 'csv'
    join public.events e on e.webinar_id = w.webinar_id and not e.is_cancelled
    join public.webinar_audience_people p on p.webinar_id = w.webinar_id and p.lead_id is not null
                                         and (p.event_id is null or p.event_id = e.id)
   where w.is_active and w.archived_at is null and w.trigger_type = 'before_event'
     and not exists (select 1 from jsonb_array_elements(w.nodes) t where t ->> 'id' = 'trigger' and t -> 'data' ->> 'send_mode' = 'bulk')
     and ((e.event_date + e.start_time) at time zone 'Asia/Kolkata') > now()
     and ((e.event_date + e.start_time) at time zone 'Asia/Kolkata') <= now() + interval '8 days'
  on conflict (workflow_id, lead_id, event_id) where event_id is not null and not is_test do nothing;
end $$;

select cron.unschedule('webinar-bulk-reminders') where exists (select 1 from cron.job where jobname = 'webinar-bulk-reminders');
select cron.schedule('webinar-bulk-reminders', '* * * * *', $c$ select private.webinar_bulk_tick(); $c$);
