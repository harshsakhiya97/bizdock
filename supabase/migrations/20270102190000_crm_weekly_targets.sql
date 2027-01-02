-- Weekly targets & progress report (Pride, 2 Jan 2027): one WhatsApp message a week for the studio business and the
-- paid-podcast business, over the 7 days ending p_to (Sunday to Saturday when it runs on Saturday night 12).
--  * public.crm_weekly_targets(p_tenant, p_to, p_studio, p_podcast): the template's parameters {"1".."10"}
--      1  range (DD/MM to DD/MM)
--      2  studio: money received in the week (invoice payments + booking payments of bookings without an invoice)
--      3  studio: of that, for studio bookings (bookings with a studio)
--      4  studio: ads spent (Facebook + Google of the business's funnels, as the daily ads report splits them)
--      5  podcast: money received in the week
--      6  podcast: of that, token / advance payments
--      7  podcast: balance in pipeline (pending invoice payments + unpaid balance of bookings without an invoice)
--      8  podcast: leads received in the week
--      9  podcast: meetings held in the week (lead meetings marked done)
--     10  podcast: closings in the week (bookings made, with how many are still unpaid)
--  * Workflows "Every day at a time" (trigger_type 'schedule') can be limited to some weekdays: trigger data.weekdays
--    [0..6], 0 = Sunday, India time. No weekdays = every day, as before.
-- Only adds (a function) and widens the schedule tick; nothing is deleted.

create or replace function public.crm_weekly_targets(p_tenant uuid, p_to date, p_studio uuid, p_podcast uuid)
returns jsonb
language plpgsql security definer set search_path to ''
as $$
declare
  f date := p_to - 6;
  t0 timestamptz := (f::timestamp at time zone 'Asia/Kolkata');
  t1 timestamptz := ((p_to + 1)::timestamp at time zone 'Asia/Kolkata');
  s_coll numeric; s_rent numeric; s_ads numeric;
  p_coll numeric; p_token numeric; p_bal numeric; p_leads int; p_meet int; p_close int; p_unpaid int;
  rs text := '₹';
begin
  -- money received in the week for a business: paid invoice payments, and paid booking payments of bookings that have no invoice
  select coalesce(sum(x.amount), 0), coalesce(sum(x.amount) filter (where x.studio), 0) into s_coll, s_rent
    from (select ip.amount, exists (select 1 from public.bookings b where b.invoice_id = i.id and b.studio_id is not null) studio
            from public.invoice_payments ip join public.invoices i on i.id = ip.invoice_id
           where i.tenant_id = p_tenant and i.business_id = p_studio and ip.status = 'paid' and ip.paid_on between f and p_to
          union all
          select bp.amount, b.studio_id is not null
            from public.booking_payments bp join public.bookings b on b.id = bp.booking_id
           where b.tenant_id = p_tenant and b.business_id = p_studio and b.invoice_id is null and bp.status = 'paid' and bp.paid_on between f and p_to) x;

  -- ads spent by the studio business's funnels: Facebook ad sets / campaigns linked to them, Google campaigns linked to them
  -- (a Google campaign linked to several funnels split equally among them)
  with fl as (select id from public.funnels where tenant_id = p_tenant and business_id = p_studio),
       links as (select funnel_id, campaign_id, adset_id from public.funnel_ad_links where tenant_id = p_tenant),
       fb as (select coalesce((select l.funnel_id from links l where l.adset_id = i.adset_id limit 1),
                              (select l.funnel_id from links l where l.adset_id is null and l.campaign_id = a.campaign_id limit 1)) fid, i.spend
                from public.meta_insights i join public.meta_adsets a on a.adset_id = i.adset_id and a.tenant_id = i.tenant_id
               where i.tenant_id = p_tenant and i.day between f and p_to),
       g as (select gl.funnel_id fid, i.spend / (select count(*) from public.funnel_google_links g2 where g2.tenant_id = gl.tenant_id and g2.campaign_id = gl.campaign_id) spend
               from public.google_insights i join public.funnel_google_links gl on gl.campaign_id = i.campaign_id and gl.tenant_id = i.tenant_id
              where i.tenant_id = p_tenant and i.level = 'campaign' and i.day between f and p_to)
  select coalesce(sum(spend), 0) into s_ads from (select * from fb union all select * from g) x where x.fid in (select id from fl);

  select coalesce(sum(x.amount), 0), coalesce(sum(x.amount) filter (where x.label ilike any (array['%token%', '%advance%'])), 0) into p_coll, p_token
    from (select ip.amount, ip.label
            from public.invoice_payments ip join public.invoices i on i.id = ip.invoice_id
           where i.tenant_id = p_tenant and i.business_id = p_podcast and ip.status = 'paid' and ip.paid_on between f and p_to
          union all
          select bp.amount, bp.label
            from public.booking_payments bp join public.bookings b on b.id = bp.booking_id
           where b.tenant_id = p_tenant and b.business_id = p_podcast and b.invoice_id is null and bp.status = 'paid' and bp.paid_on between f and p_to) x;

  select coalesce((select sum(ip.amount) from public.invoice_payments ip join public.invoices i on i.id = ip.invoice_id
                    where i.tenant_id = p_tenant and i.business_id = p_podcast and ip.status = 'pending'), 0)
       + coalesce((select sum(greatest(b.total_amount - b.paid_amount, 0)) from public.bookings b
                    where b.tenant_id = p_tenant and b.business_id = p_podcast and b.invoice_id is null and b.status <> 'cancelled'), 0)
    into p_bal;

  select count(*) into p_leads from public.leads l
   where l.tenant_id = p_tenant and l.business_id = p_podcast and not l.is_archived and l.created_at >= t0 and l.created_at < t1;

  select count(*) into p_meet from public.meetings m join public.leads l on l.id = m.lead_id
   where m.tenant_id = p_tenant and l.business_id = p_podcast and m.status = 'done' and m.meeting_date between f and p_to;

  select count(*), count(*) filter (where b.paid_amount <= 0) into p_close, p_unpaid from public.bookings b
   where b.tenant_id = p_tenant and b.business_id = p_podcast and b.status <> 'cancelled' and b.created_at >= t0 and b.created_at < t1;

  return jsonb_build_object(
    '1', to_char(f, 'DD/MM') || ' to ' || to_char(p_to, 'DD/MM'),
    '2', rs || to_char(s_coll, 'FM99,99,99,990'),
    '3', rs || to_char(s_rent, 'FM99,99,99,990'),
    '4', rs || to_char(round(s_ads), 'FM99,99,99,990'),
    '5', rs || to_char(p_coll, 'FM99,99,99,990'),
    '6', rs || to_char(p_token, 'FM99,99,99,990'),
    '7', rs || to_char(p_bal, 'FM99,99,99,990'),
    '8', p_leads::text,
    '9', p_meet::text,
    '10', p_close || case when p_close = 0 then ''
                          when p_unpaid = p_close then ' (payment pending)'
                          when p_unpaid > 0 then ' (' || p_unpaid || ' payment pending)'
                          else ' (paid)' end);
end;
$$;
revoke all on function public.crm_weekly_targets(uuid, date, uuid, uuid) from public, anon, authenticated;
grant execute on function public.crm_weekly_targets(uuid, date, uuid, uuid) to service_role;

-- "Every day at a time" workflows: optionally only on some weekdays (trigger data.weekdays, 0 = Sunday, India time)
create or replace function private.workflow_schedule_tick()
returns integer
language plpgsql security definer set search_path to ''
as $$
declare n integer := 0; today text := to_char(now() at time zone 'Asia/Kolkata', 'YYYY-MM-DD');
  dow int := extract(dow from (now() at time zone 'Asia/Kolkata'))::int;
begin
  insert into public.workflow_runs (tenant_id, workflow_id, lead_id, payload, next_at)
  select w.tenant_id, w.id, null, jsonb_build_object('schedule_day', today), now()
  from public.workflows w
  cross join lateral (select t->'data'->>'time' as at, t->'data'->'weekdays' as wd from jsonb_array_elements(w.nodes) t where t->>'type' = 'trigger' limit 1) tr
  where w.is_active and w.archived_at is null and w.trigger_type = 'schedule'
    and tr.at ~ '^\d{2}:\d{2}$'
    and (tr.wd is null or jsonb_typeof(tr.wd) <> 'array' or jsonb_array_length(tr.wd) = 0 or tr.wd @> to_jsonb(dow))
    -- within the hour after the time (turning a workflow on later in the day doesn't start a run at once)
    and (now() at time zone 'Asia/Kolkata')::time - tr.at::time between interval '0' and interval '59 minutes'
    and not exists (select 1 from public.workflow_runs r where r.workflow_id = w.id and r.is_test = false and r.payload->>'schedule_day' = today);
  get diagnostics n = row_count;
  return n;
end;
$$;
