-- Inner Circle report (Amiett, CEO view): one row per member — joined, valid till, terms, billed / paid / pending, where they
-- came from (had MAA, a Sampann Sadhana batch, 21 Days, another course before, or Inner Circle was their first purchase).
-- Members = 'Inner Circle · 1 year' subscriptions (not cancelled), plus people who bought the Inner Circle course without one
-- (12 months from purchase). Paid = subscription payments recorded; for course-only members, what the purchase was paid.
create or replace function private.mgmt_ic_members(p_tenant uuid)
returns table (lead_id uuid, joined date, valid_till date, terms int, billed numeric, paid numeric, source text)
language sql stable security definer set search_path = '' as $$
  with s as (
    select s.id, s.lead_id, s.start_date, s.end_date, coalesce(s.amount, 0) amount
      from public.subscriptions s join public.subscription_plans sp on sp.id = s.plan_id
     where s.tenant_id = p_tenant and sp.name ilike 'Inner Circle%' and s.cancelled_at is null and s.lead_id is not null),
  pay as (select x.subscription_id, sum(x.amount) paid from public.subscription_payments x where x.tenant_id = p_tenant group by 1),
  sm as (
    select s.lead_id, min(s.start_date) joined, max(s.end_date) valid_till, count(*)::int terms, sum(s.amount) billed, sum(coalesce(pay.paid, 0)) paid
      from s left join pay on pay.subscription_id = s.id group by s.lead_id),
  pm as (
    select pu.lead_id, min(pu.purchase_date) joined, (max(pu.purchase_date) + interval '12 months')::date valid_till, count(*)::int terms,
           sum(pu.total_amount) billed, sum(coalesce(pu.paid_amount, pu.total_amount)) paid
      from public.purchases pu join public.products pr on pr.id = pu.product_id
     where pu.tenant_id = p_tenant and pu.status = 'active' and pu.tm_revoked_at is null and pr.course_group = 'Inner Circle' and pu.lead_id is not null
     group by pu.lead_id),
  m as (
    select * from sm
    union all
    select * from pm where pm.lead_id not in (select sm.lead_id from sm)),
  pe as (select * from private.mgmt_people_prog(p_tenant, 'ss')),
  ma as (select x.lead_id, x.joined from private.mgmt_maa_members(p_tenant) x),
  ssr as (select r.lead_id, min(r.reg_date) d from private.mgmt_batch_reg(p_tenant, 'ss') r group by 1),
  dmr as (select r.lead_id, min(r.reg_date) d from private.mgmt_batch_reg(p_tenant, 'dmm') r group by 1)
  select m.lead_id, m.joined, m.valid_till, m.terms, coalesce(m.billed, 0), coalesce(m.paid, 0),
         case when ma.joined < m.joined then 'maa'
              when ssr.d < m.joined then 'ss'
              when dmr.d < m.joined then 'dmm'
              when pe.first_date < m.joined then 'other'
              else 'new' end
    from m left join ma on ma.lead_id = m.lead_id left join ssr on ssr.lead_id = m.lead_id
    left join dmr on dmr.lead_id = m.lead_id left join pe on pe.lead_id = m.lead_id
$$;
revoke all on function private.mgmt_ic_members(uuid) from public, anon, authenticated;

create or replace function public.mgmt_ic(p_tenant uuid)
returns jsonb
language plpgsql stable security definer set search_path = '' set statement_timeout to '30s' as $$
declare res jsonb;
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  with
  mm as (select * from private.mgmt_ic_members(p_tenant)),
  up as (select x.lead_id from private.mgmt_maa_members(p_tenant) x where x.valid_till >= current_date and x.lead_id not in (select lead_id from mm)),
  months as (select generate_series(date_trunc('month', (select min(joined) from mm)), date_trunc('month', greatest(current_date, (select max(joined) from mm))), interval '1 month')::date m)
  select jsonb_build_object(
    'today', current_date,
    'total', (select count(*) from mm),
    'active', (select count(*) from mm where valid_till >= current_date),
    'ended', (select count(*) from mm where valid_till < current_date),
    'renewed', (select count(*) from mm where terms > 1),
    'expiring30', (select count(*) from mm where valid_till between current_date and current_date + 30),
    'expiring90', (select count(*) from mm where valid_till between current_date and current_date + 90),
    'expiring180', (select count(*) from mm where valid_till between current_date and current_date + 180),
    'term_over', (select count(*) from mm where joined + interval '12 months' <= current_date),
    'term_over_renewed', (select count(*) from mm where joined + interval '12 months' <= current_date and terms > 1),
    'billed', (select coalesce(sum(billed), 0) from mm),
    'paid', (select coalesce(sum(paid), 0) from mm),
    'pending', (select coalesce(sum(greatest(billed - paid, 0)), 0) from mm),
    'full', (select count(*) from mm where billed > 0 and paid >= billed),
    'part', (select count(*) from mm where paid > 0 and paid < billed),
    'none', (select count(*) from mm where billed > 0 and paid = 0),
    'maa', (select count(*) from mm where source = 'maa'),
    'ss', (select count(*) from mm where source = 'ss'),
    'dmm', (select count(*) from mm where source = 'dmm'),
    'other', (select count(*) from mm where source = 'other'),
    'new', (select count(*) from mm where source = 'new'),
    'upsell', (select count(*) from up),
    'months', (select jsonb_agg(jsonb_build_object(
        'm', to_char(mo.m, 'YYYY-MM'),
        'joined', (select count(*) from mm where date_trunc('month', joined) = mo.m),
        'active', (select count(*) from mm where date_trunc('month', joined) = mo.m and valid_till >= current_date),
        'ended', (select count(*) from mm where date_trunc('month', joined) = mo.m and valid_till < current_date),
        'renewed', (select count(*) from mm where date_trunc('month', joined) = mo.m and terms > 1),
        'billed', (select coalesce(sum(billed), 0) from mm where date_trunc('month', joined) = mo.m),
        'paid', (select coalesce(sum(paid), 0) from mm where date_trunc('month', joined) = mo.m),
        'ending', (select count(*) from mm where date_trunc('month', valid_till) = mo.m)
      ) order by mo.m) from months mo))
    into res;
  return res;
end $$;
revoke all on function public.mgmt_ic(uuid) from public, anon;
grant execute on function public.mgmt_ic(uuid) to authenticated;

-- people list: kind 'ic', p_a = YYYY-MM (joining month) or 'all', p_b = all | active | ended | renewed | expiring30 | expiring90 |
-- expiring180 | term_over_renewed | term_over_not | maa | ss | dmm | other | new | pending | full | part | none | upsell
do $$
declare d text;
begin
  d := pg_get_functiondef('public.mgmt_report_people(uuid,text,text,text,date,date)'::regprocedure);
  if position('mgmt_ic_members' in d) = 0 then
    d := replace(d, E'    union all\n    select g.lead_id, g.d, g.amount, case when g.is_new',
                    E'    union all\n'
                 || E'    select ic.lead_id, ic.joined, ic.billed,\n'
                 || E'           case ic.source when ''maa'' then ''Had MAA'' when ''ss'' then ''From Sampann Sadhana'' when ''dmm'' then ''From 21 Days'' when ''other'' then ''From another course'' else ''Inner Circle was their first purchase'' end\n'
                 || E'             || '' · joined '' || to_char(ic.joined, ''DD Mon YYYY'') || '' · valid till '' || to_char(ic.valid_till, ''DD Mon YYYY'')\n'
                 || E'             || '' · billed ₹'' || to_char(ic.billed, ''FM99,99,99,999'') || '' · paid ₹'' || to_char(ic.paid, ''FM99,99,99,999'')\n'
                 || E'             || case when ic.billed > ic.paid then '' · pending ₹'' || to_char(ic.billed - ic.paid, ''FM99,99,99,999'') else '''' end\n'
                 || E'             || case when ic.terms > 1 then '' · '' || ic.terms || '' terms'' else '''' end\n'
                 || E'      from private.mgmt_ic_members(p_tenant) ic\n'
                 || E'     where p_kind = ''ic'' and (p_a = ''all'' or to_char(ic.joined, ''YYYY-MM'') = p_a) and (\n'
                 || E'           p_b = ''all'' or (p_b in (''maa'', ''ss'', ''dmm'', ''other'', ''new'') and ic.source = p_b)\n'
                 || E'        or (p_b = ''active'' and ic.valid_till >= current_date) or (p_b = ''ended'' and ic.valid_till < current_date) or (p_b = ''renewed'' and ic.terms > 1)\n'
                 || E'        or (p_b = ''expiring30'' and ic.valid_till between current_date and current_date + 30)\n'
                 || E'        or (p_b = ''expiring90'' and ic.valid_till between current_date and current_date + 90)\n'
                 || E'        or (p_b = ''expiring180'' and ic.valid_till between current_date and current_date + 180)\n'
                 || E'        or (p_b = ''term_over_renewed'' and ic.joined + interval ''12 months'' <= current_date and ic.terms > 1)\n'
                 || E'        or (p_b = ''term_over_not'' and ic.joined + interval ''12 months'' <= current_date and ic.terms = 1)\n'
                 || E'        or (p_b = ''pending'' and ic.billed > ic.paid) or (p_b = ''full'' and ic.billed > 0 and ic.paid >= ic.billed)\n'
                 || E'        or (p_b = ''part'' and ic.paid > 0 and ic.paid < ic.billed) or (p_b = ''none'' and ic.billed > 0 and ic.paid = 0))\n'
                 || E'    union all\n'
                 || E'    select x.lead_id, x.joined, x.revenue, ''MAA active till '' || to_char(x.valid_till, ''DD Mon YYYY'') || '' · no Inner Circle''\n'
                 || E'      from private.mgmt_maa_members(p_tenant) x\n'
                 || E'     where p_kind = ''ic'' and p_b = ''upsell'' and x.valid_till >= current_date\n'
                 || E'       and x.lead_id not in (select y.lead_id from private.mgmt_ic_members(p_tenant) y)\n'
                 || E'    union all\n    select g.lead_id, g.d, g.amount, case when g.is_new');
    if position('mgmt_ic_members' in d) = 0 then raise exception 'mgmt_report_people: text not found'; end if;
    execute d;
  end if;
end $$;
