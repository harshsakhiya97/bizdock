-- CEO report: Studio visits per lead (meetings.purpose = 'studio_visit'): planned (not cancelled) and done.
-- CEO report: cost per sale counts a sale as a lead Closed / Won, or a booking (studio slot booked) made in the dates.
-- CEO report: token received counts only payments above ₹199 (the ₹99 / ₹199 meeting-booking fees are left out).
-- CEO report: funnel steps per lead (AI call, payment / token received, studio booking, shoot paid in full).
-- Same function as 20261207210000_ceo_report.sql, with these per-lead fields added. Read-only.
-- Reports → CEO report: money in (revenue, ad spend, return on ad spend), cost per sale per funnel, the funnel's
-- leaks (lead → called → connected → meeting → closed), speed to lead, the team scorecard and the money stuck now.
-- Leads of the dates come back one row each (the page counts the boxes and lists the leads behind a number).
create or replace function public.ceo_report(p_tenant uuid, p_from date, p_to date, p_business uuid default null)
returns jsonb language sql stable security definer set search_path = '' as $$
  with b as (
    select p_from f, p_to t, (p_from - (p_to - p_from + 1)) pf,
           (p_from::timestamp at time zone 'Asia/Kolkata') d0, ((p_to + 1)::timestamp at time zone 'Asia/Kolkata') d1,
           ((p_from - (p_to - p_from + 1))::timestamp at time zone 'Asia/Kolkata') pd0,
           (now() at time zone 'Asia/Kolkata')::date today,
           '00000000-0000-0000-0000-000000000000'::uuid zero
     where private.has_permission(p_tenant, 'ceo_report', 'view')
  ),
  -- money collected (same as the owner dashboard): invoice payments, Razorpay payments without an invoice, TagMango
  rev as (
    select coalesce(i.business_id, b.zero) bid, ip.paid_on as day, ip.amount::numeric amt
      from public.invoice_payments ip join public.invoices i on i.id = ip.invoice_id, b
     where ip.tenant_id = p_tenant and ip.status = 'paid' and ip.paid_on between b.pf and b.t
    union all
    select coalesce(l.business_id, b.zero), (r.paid_at at time zone 'Asia/Kolkata')::date, (r.amount - coalesce(r.amount_refunded, 0))::numeric
      from public.razorpay_payments r left join public.leads l on l.id = r.lead_id, b
     where r.tenant_id = p_tenant and r.captured and r.invoice_id is null and r.paid_at >= b.pd0 and r.paid_at < b.d1
    union all
    select coalesce(pu.business_id, b.zero), pp.paid_on, (pp.amount - coalesce(pu.refund_amount, 0))::numeric
      from public.purchase_payments pp join public.purchases pu on pu.id = pp.purchase_id, b
     where pp.tenant_id = p_tenant and pp.status = 'paid' and pp.paid_on between b.pf and b.t and pu.external_ref like 'tagmango:%'
  ),
  -- ad spend with GST, with the funnel its campaign (or ad set) is linked to
  spend as (
    select coalesce(fn.business_id, b.zero) bid, lk.funnel_id, mi.day, (mi.spend * (1 + coalesce(a.gst_rate, 18) / 100))::numeric amt
      from public.meta_insights mi
      join public.meta_ad_accounts a on a.id = mi.account_id
      left join lateral (select l.funnel_id from public.funnel_ad_links l
                          where l.tenant_id = mi.tenant_id and l.campaign_id = mi.campaign_id and (l.adset_id is null or l.adset_id = mi.adset_id)
                          order by l.adset_id nulls last limit 1) lk on true
      left join public.funnels fn on fn.id = lk.funnel_id, b
     where mi.tenant_id = p_tenant and mi.day between b.pf and b.t
    union all
    select coalesce(fn.business_id, b.zero), lk.funnel_id, gi.day, (gi.spend * (1 + coalesce(a.gst_rate, 18) / 100))::numeric
      from public.google_insights gi
      join public.google_ad_accounts a on a.id = gi.account_id
      left join lateral (select l.funnel_id from public.funnel_google_links l where l.tenant_id = gi.tenant_id and l.campaign_id = gi.campaign_id limit 1) lk on true
      left join public.funnels fn on fn.id = lk.funnel_id, b
     where gi.tenant_id = p_tenant and gi.level = 'campaign' and gi.day between b.pf and b.t
  ),
  rev_s as (select * from rev where bid <> '00000000-0000-0000-0000-000000000000' and (p_business is null or bid = p_business)),
  spend_s as (select * from spend where bid <> '00000000-0000-0000-0000-000000000000' and (p_business is null or bid = p_business)),
  money as (
    select coalesce((select sum(amt) from rev_s, b where day >= b.f), 0) revenue,
           coalesce((select sum(amt) from rev_s, b where day < b.f), 0) revenue_prev,
           coalesce((select sum(amt) from spend_s, b where day >= b.f), 0) ad_spend,
           coalesce((select sum(amt) from spend_s, b where day < b.f), 0) ad_spend_prev,
           (select count(*) from public.expenses e where e.tenant_id = p_tenant) expense_rows
  ),
  conn_out as (select o.id from public.follow_up_outcomes o where o.tenant_id = p_tenant and o.name ilike 'connected%'),
  -- the leads that came in on these dates, one row each
  ld as (
    select l.id, nullif(trim(concat_ws(' ', l.first_name, l.last_name)), '') name, l.phone, l.created_at, l.funnel_id, fn.name funnel,
           l.owner_id, coalesce(p.full_name, p.email) owner, l.temperature,
           (l.temperature = 'closed' or s.kind = 'won') closed
      from public.leads l
      left join public.funnel_stages s on s.id = l.stage_id
      left join public.funnels fn on fn.id = l.funnel_id
      left join public.tenant_members m on m.id = l.owner_id
      left join public.profiles p on p.id = m.user_id, b
     where l.tenant_id = p_tenant and not coalesce(l.is_archived, false) and l.created_at >= b.d0 and l.created_at < b.d1
       and (p_business is null or l.business_id = p_business)
  ),
  ldx as (
    select ld.*,
           -- the first human call after the lead came in: a Callyzer call or a logged follow-up call
           (select round(extract(epoch from (min(x.at) - ld.created_at)) / 60)::int from (
              select c.started_at at from public.calls c
               where c.lead_id = ld.id and c.started_at >= ld.created_at
                 and (c.direction = 'outgoing' or c.outcome = 'Connected' or (c.outcome is null and c.duration_sec > 0 and c.direction = 'incoming'))
              union all
              select f.completed_at from public.follow_ups f
               where f.lead_id = ld.id and f.mode = 'call' and f.status = 'done' and f.completed_at >= ld.created_at) x) first_call_min,
           (exists (select 1 from public.calls c where c.lead_id = ld.id
                     and (c.outcome = 'Connected' or (c.outcome is null and c.duration_sec > 0 and c.direction in ('outgoing', 'incoming'))))
             or exists (select 1 from public.follow_ups f where f.lead_id = ld.id and f.mode = 'call' and f.status = 'done'
                        and f.outcome_id in (select id from conn_out))) connected,
           exists (select 1 from public.meetings mt where mt.lead_id = ld.id and mt.kind = 'lead' and mt.status <> 'cancelled') met,
           exists (select 1 from public.meetings mt where mt.lead_id = ld.id and mt.kind = 'lead' and mt.status = 'done') met_done,
           exists (select 1 from public.ai_calls a where a.lead_id = ld.id and coalesce(a.status, '') not in ('failed', 'expired')) ai_called,
           -- a studio booking (not cancelled), one with some money paid, one paid in full
           exists (select 1 from public.bookings k where k.lead_id = ld.id and k.status <> 'cancelled') booked,
           exists (select 1 from public.bookings k where k.lead_id = ld.id and k.status <> 'cancelled' and coalesce(k.paid_amount, 0) > 199) booking_paid,
           exists (select 1 from public.bookings k where k.lead_id = ld.id and k.status <> 'cancelled'
                    and coalesce(k.total_amount, 0) > 0 and coalesce(k.paid_amount, 0) >= k.total_amount) booking_full,
           -- any money from the lead: a booking, an invoice payment or a Razorpay payment
           (exists (select 1 from public.bookings k where k.lead_id = ld.id and k.status <> 'cancelled' and coalesce(k.paid_amount, 0) > 199)
             or exists (select 1 from public.invoice_payments ip join public.invoices i on i.id = ip.invoice_id where i.lead_id = ld.id and ip.status = 'paid' and ip.amount > 199)
             or exists (select 1 from public.razorpay_payments r where r.lead_id = ld.id and r.captured and r.amount - coalesce(r.amount_refunded, 0) > 199)) paid_any,
           -- Studio Rental: a Studio visit booked from a follow-up (not cancelled), and one marked Done
           exists (select 1 from public.meetings mt where mt.lead_id = ld.id and mt.purpose = 'studio_visit' and mt.status <> 'cancelled') sv_planned,
           exists (select 1 from public.meetings mt where mt.lead_id = ld.id and mt.purpose = 'studio_visit' and mt.status = 'done') sv_done
      from ld
  ),
  -- cost per sale: each funnel's ad spend for the dates against its leads and closed leads
  fun as (
    select fn.id, fn.name,
           coalesce((select sum(sp.amt) from spend_s sp, b where sp.funnel_id = fn.id and sp.day >= b.f), 0) spend,
           (select count(*) from ld where ld.funnel_id = fn.id) leads,
           -- sales: leads of these dates that are Closed / Won, and leads of this funnel with a booking (slot booked) made in the dates
           (select count(*) from (
              select ld.id from ld where ld.funnel_id = fn.id and ld.closed
              union
              select k.lead_id from public.bookings k join public.leads l2 on l2.id = k.lead_id, b
               where k.tenant_id = p_tenant and l2.funnel_id = fn.id and k.status <> 'cancelled' and k.created_at >= b.d0 and k.created_at < b.d1) x) closed
      from public.funnels fn
     where fn.tenant_id = p_tenant and fn.archived_at is null and (p_business is null or fn.business_id = p_business)
  ),
  unlinked as (select coalesce(sum(sp.amt), 0) spend from spend sp, b where sp.funnel_id is null and sp.day >= b.f and p_business is null),
  -- the team: follow-ups done in the dates and overdue now
  team as (
    select m.id, coalesce(p.full_name, p.email) name,
           (select count(*) from public.follow_ups f, b where f.tenant_id = p_tenant and f.completed_by = m.id and f.status = 'done'
             and f.completed_at >= b.d0 and f.completed_at < b.d1) fu_done,
           (select count(*) from public.follow_ups f where f.tenant_id = p_tenant and f.assigned_to = m.id and f.status = 'pending' and f.due_at < now()) overdue,
           (select count(*) from public.meetings mt, b where mt.tenant_id = p_tenant and mt.kind = 'lead' and mt.assigned_to = m.id and mt.status = 'done'
             and mt.meeting_date between b.f and b.t) meetings_done
      from public.tenant_members m join public.profiles p on p.id = m.user_id
     where m.tenant_id = p_tenant and m.status = 'active' and not coalesce(m.is_support, false)
  ),
  -- money stuck right now (whatever the dates)
  open_leads as (
    select l.* from public.leads l left join public.funnel_stages s on s.id = l.stage_id
     where l.tenant_id = p_tenant and not coalesce(l.is_archived, false) and coalesce(s.kind, 'open') = 'open'
       and coalesce(l.temperature, '') not in ('not_interested', 'closed') and (p_business is null or l.business_id = p_business)
  ),
  hot_waiting as (
    select l.id lead_id, nullif(trim(concat_ws(' ', l.first_name, l.last_name)), '') name, l.phone, l.temperature what,
           greatest(l.created_at, (select max(x.at) from (
             select c.started_at at from public.calls c where c.lead_id = l.id
             union all select f.completed_at from public.follow_ups f where f.lead_id = l.id and f.status = 'done') x)) at,
           l.estimated_amount amount
      from open_leads l
     where l.temperature = 'hot'
       and not exists (select 1 from public.calls c where c.lead_id = l.id and c.started_at > now() - interval '48 hours')
       and not exists (select 1 from public.follow_ups f where f.lead_id = l.id and f.status = 'done' and f.completed_at > now() - interval '48 hours')
  ),
  fu_overdue as (
    select f.lead_id, nullif(trim(concat_ws(' ', l.first_name, l.last_name)), '') name, l.phone, coalesce(p.full_name, p.email) what, f.due_at at, l.estimated_amount amount
      from public.follow_ups f join public.leads l on l.id = f.lead_id
      left join public.tenant_members m on m.id = f.assigned_to left join public.profiles p on p.id = m.user_id
     where f.tenant_id = p_tenant and f.status = 'pending' and f.due_at < now() and (p_business is null or l.business_id = p_business)
  ),
  meet_unmarked as (
    select mt.lead_id, coalesce(nullif(trim(concat_ws(' ', l.first_name, l.last_name)), ''), mt.title) name, l.phone, coalesce(p.full_name, p.email) what,
           (mt.meeting_date + coalesce(mt.start_time, '00:00'::time)) at, l.estimated_amount amount
      from public.meetings mt left join public.leads l on l.id = mt.lead_id
      left join public.tenant_members m on m.id = mt.assigned_to left join public.profiles p on p.id = m.user_id, b
     where mt.tenant_id = p_tenant and mt.kind = 'lead' and mt.status = 'scheduled' and mt.meeting_date < b.today
       and (p_business is null or mt.business_id = p_business)
  ),
  unpaid as (
    select i.lead_id, coalesce(i.client_name, i.invoice_no) name, i.phone, i.invoice_no what, ip.due_on::timestamp at, ip.amount::numeric amount
      from public.invoice_payments ip join public.invoices i on i.id = ip.invoice_id, b
     where ip.tenant_id = p_tenant and ip.status = 'pending' and ip.due_on < b.today and (p_business is null or i.business_id = p_business)
  )
  select case when not exists (select 1 from b) then null else jsonb_build_object(
    'money', (select to_jsonb(money) from money),
    'funnels', coalesce((select jsonb_agg(to_jsonb(fun) order by fun.spend desc, fun.leads desc) from fun where fun.spend > 0 or fun.leads > 0), '[]'::jsonb),
    'unlinked_spend', (select spend from unlinked),
    'leads', coalesce((select jsonb_agg(jsonb_build_object(
        'id', x.id, 'name', x.name, 'phone', x.phone, 'created_at', x.created_at, 'funnel', x.funnel, 'owner_id', x.owner_id, 'owner', x.owner,
        'closed', x.closed, 'called', x.first_call_min is not null, 'first_call_min', x.first_call_min,
        'connected', x.connected, 'met', x.met, 'met_done', x.met_done, 'funnel_id', x.funnel_id, 'ai_called', x.ai_called,
        'booked', x.booked, 'booking_paid', x.booking_paid, 'booking_full', x.booking_full, 'paid_any', x.paid_any,
        'sv_planned', x.sv_planned, 'sv_done', x.sv_done) order by x.created_at desc) from ldx x), '[]'::jsonb),
    'team', coalesce((select jsonb_agg(to_jsonb(team) order by team.name) from team), '[]'::jsonb),
    'stuck', jsonb_build_object(
      'hot', coalesce((select jsonb_agg(to_jsonb(h) order by h.at) from hot_waiting h), '[]'::jsonb),
      'overdue', coalesce((select jsonb_agg(to_jsonb(o) order by o.at) from fu_overdue o), '[]'::jsonb),
      'meetings', coalesce((select jsonb_agg(to_jsonb(u) order by u.at) from meet_unmarked u), '[]'::jsonb),
      'unpaid', coalesce((select jsonb_agg(to_jsonb(u) order by u.at) from unpaid u), '[]'::jsonb))
  ) end
$$;
revoke all on function public.ceo_report(uuid, date, date, uuid) from public, anon;
grant execute on function public.ceo_report(uuid, date, date, uuid) to authenticated;
