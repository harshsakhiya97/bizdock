-- MAA (Manifest Anything Academy) report, month by month like the Sampann Sadhana batches: a member's month = the month they
-- first bought Academy. Where they came from (bought a Sampann Sadhana batch / 21 Days before, another course, or MAA was their
-- first purchase), free or paid, active / renewed / ended, how long after their first purchase they took it, and from which
-- Sampann Sadhana batch. Real purchases only (not revoked, not TagMango's free included services).

create or replace function private.mgmt_maa_members(p_tenant uuid)
returns table (lead_id uuid, joined date, last_d date, terms int, revenue numeric, first_amt numeric, valid_till date,
               source text, first_date date, ss_batch int, ss_reg date)
language sql stable security definer set search_path = '' as $$
  with ap as (
    select pu.lead_id, pu.purchase_date d, pu.total_amount amt
      from public.purchases pu join public.products pr on pr.id = pu.product_id
     where pu.tenant_id = p_tenant and pu.status = 'active' and coalesce(pu.access_kind, 'course') = 'course' and pu.tm_revoked_at is null
       and coalesce(pu.notes, '') not ilike 'Included free on TagMango%' and pr.course_group = 'Academy' and pu.lead_id is not null),
  m as (
    select ap.lead_id, min(ap.d) joined, max(ap.d) last_d, count(*)::int terms, coalesce(sum(ap.amt), 0) revenue,
           (array_agg(ap.amt order by ap.d))[1] first_amt
      from ap group by ap.lead_id),
  pe as (select * from private.mgmt_people_prog(p_tenant, 'ss')),
  ssj as (
    select m.lead_id, max(r.batch) filter (where r.reg_date <= m.joined) b, max(r.reg_date) filter (where r.reg_date <= m.joined) rd,
           bool_or(r.reg_date < m.joined) before
      from m join private.mgmt_batch_reg(p_tenant, 'ss') r on r.lead_id = m.lead_id group by m.lead_id),
  dmj as (
    select m.lead_id, bool_or(r.reg_date < m.joined) before
      from m join private.mgmt_batch_reg(p_tenant, 'dmm') r on r.lead_id = m.lead_id group by m.lead_id)
  select m.lead_id, m.joined, m.last_d, m.terms, m.revenue, m.first_amt,
         greatest(m.joined + make_interval(months => 12 * m.terms), m.last_d + interval '12 months')::date,
         case when coalesce(ssj.before, false) then 'ss'
              when coalesce(dmj.before, false) then 'dmm'
              when pe.first_date < m.joined then 'other'
              else 'new' end,
         pe.first_date, ssj.b, ssj.rd
    from m left join ssj on ssj.lead_id = m.lead_id left join dmj on dmj.lead_id = m.lead_id left join pe on pe.lead_id = m.lead_id
$$;
revoke all on function private.mgmt_maa_members(uuid) from public, anon, authenticated;

create or replace function public.mgmt_maa(p_tenant uuid)
returns jsonb
language plpgsql stable security definer set search_path = '' set statement_timeout to '30s' as $$
declare res jsonb;
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  with
  mm as (select * from private.mgmt_maa_members(p_tenant)),
  buys as (
    select date_trunc('month', pu.purchase_date)::date m, count(*) n, coalesce(sum(pu.total_amount), 0) amt
      from public.purchases pu join public.products pr on pr.id = pu.product_id
     where pu.tenant_id = p_tenant and pu.status = 'active' and coalesce(pu.access_kind, 'course') = 'course' and pu.tm_revoked_at is null
       and coalesce(pu.notes, '') not ilike 'Included free on TagMango%' and pr.course_group = 'Academy'
     group by 1),
  months as (select generate_series(date_trunc('month', (select min(joined) from mm)), date_trunc('month', current_date), interval '1 month')::date m),
  ssp as (select r.batch, count(distinct r.lead_id) participants from private.mgmt_batch_rows(p_tenant, 'ss') r group by r.batch)
  select jsonb_build_object(
    'today', current_date,
    'total', (select count(*) from mm),
    'active', (select count(*) from mm where valid_till >= current_date),
    'ended', (select count(*) from mm where valid_till < current_date),
    'renewed', (select count(*) from mm where terms > 1),
    'expiring30', (select count(*) from mm where valid_till between current_date and current_date + 30),
    'expiring90', (select count(*) from mm where valid_till between current_date and current_date + 90),
    -- members whose first 12 months are over: how many renewed
    'term_over', (select count(*) from mm where joined + interval '12 months' <= current_date),
    'term_over_renewed', (select count(*) from mm where joined + interval '12 months' <= current_date and terms > 1),
    'ending_next', (select coalesce(jsonb_agg(jsonb_build_object('m', to_char(x.m, 'YYYY-MM'), 'n', x.n) order by x.m), '[]'::jsonb) from (
        select date_trunc('month', valid_till)::date m, count(*) n from mm
         where valid_till >= date_trunc('month', current_date) and valid_till < date_trunc('month', current_date) + interval '3 months' group by 1) x),
    'months', (select jsonb_agg(jsonb_build_object(
        'm', to_char(mo.m, 'YYYY-MM'),
        'joined', (select count(*) from mm where date_trunc('month', joined) = mo.m),
        'ss', (select count(*) from mm where date_trunc('month', joined) = mo.m and source = 'ss'),
        'dmm', (select count(*) from mm where date_trunc('month', joined) = mo.m and source = 'dmm'),
        'other', (select count(*) from mm where date_trunc('month', joined) = mo.m and source = 'other'),
        'new', (select count(*) from mm where date_trunc('month', joined) = mo.m and source = 'new'),
        'free', (select count(*) from mm where date_trunc('month', joined) = mo.m and coalesce(first_amt, 0) = 0),
        'first_revenue', (select coalesce(sum(first_amt), 0) from mm where date_trunc('month', joined) = mo.m),
        'active', (select count(*) from mm where date_trunc('month', joined) = mo.m and valid_till >= current_date),
        'renewed', (select count(*) from mm where date_trunc('month', joined) = mo.m and terms > 1),
        'ended', (select count(*) from mm where date_trunc('month', joined) = mo.m and valid_till < current_date),
        't30', (select count(*) from mm where date_trunc('month', joined) = mo.m and joined - first_date <= 30),
        't90', (select count(*) from mm where date_trunc('month', joined) = mo.m and joined - first_date between 31 and 90),
        't365', (select count(*) from mm where date_trunc('month', joined) = mo.m and joined - first_date between 91 and 365),
        't365p', (select count(*) from mm where date_trunc('month', joined) = mo.m and joined - first_date > 365),
        'purchases', coalesce(b.n, 0), 'revenue', coalesce(b.amt, 0),
        'days', (select jsonb_agg(c order by dd) from (
            select dd, (select count(*) from mm where joined = mo.m + dd - 1) c
              from generate_series(1, extract(day from (mo.m + interval '1 month - 1 day'))::int) dd) z)
      ) order by mo.m) from months mo left join buys b on b.m = mo.m),
    'ss_batches', (select coalesce(jsonb_agg(jsonb_build_object('batch', x.b, 'members', x.n, 'within30', x.w30, 'participants', ssp.participants) order by x.b desc), '[]'::jsonb) from (
        select ss_batch b, count(*) n, count(*) filter (where joined - ss_reg <= 30) w30 from mm where source = 'ss' and ss_batch is not null group by ss_batch) x
        left join ssp on ssp.batch = x.b))
    into res;
  return res;
end $$;
revoke all on function public.mgmt_maa(uuid) from public, anon;
grant execute on function public.mgmt_maa(uuid) to authenticated;

-- people list: kind 'maa', p_a = YYYY-MM (joining month) or 'all', p_b = all | ss | dmm | other | new | free | paid | active |
-- renewed | ended | t30 | t90 | t365 | t365p | expiring30 | expiring90 | term_over_renewed | term_over_not | ending (p_from = month start) | ssbatch:N
do $$
declare d text;
begin
  d := pg_get_functiondef('public.mgmt_report_people(uuid,text,text,text,date,date)'::regprocedure);
  if position('mgmt_maa_members' in d) = 0 then
    d := replace(d, E'    union all\n    select g.lead_id, g.d, g.amount, case when g.is_new',
                    E'    union all\n'
                 || E'    select ma.lead_id, ma.joined, ma.revenue,\n'
                 || E'           case ma.source when ''ss'' then ''From Sampann Sadhana'' || coalesce('' (Batch '' || ma.ss_batch || '')'', '''') when ''dmm'' then ''From 21 Days'' when ''other'' then ''From another course'' else ''MAA was their first purchase'' end\n'
                 || E'             || '' · joined '' || to_char(ma.joined, ''DD Mon YYYY'') || '' · valid till '' || to_char(ma.valid_till, ''DD Mon YYYY'')\n'
                 || E'             || case when ma.terms > 1 then '' · renewed'' else '''' end || case when coalesce(ma.first_amt, 0) = 0 then '' · free'' else '''' end\n'
                 || E'      from private.mgmt_maa_members(p_tenant) ma\n'
                 || E'     where p_kind = ''maa'' and (p_a = ''all'' or to_char(ma.joined, ''YYYY-MM'') = p_a) and (\n'
                 || E'           p_b = ''all'' or (p_b in (''ss'', ''dmm'', ''other'', ''new'') and ma.source = p_b)\n'
                 || E'        or (p_b = ''free'' and coalesce(ma.first_amt, 0) = 0) or (p_b = ''paid'' and coalesce(ma.first_amt, 0) > 0)\n'
                 || E'        or (p_b = ''active'' and ma.valid_till >= current_date) or (p_b = ''ended'' and ma.valid_till < current_date) or (p_b = ''renewed'' and ma.terms > 1)\n'
                 || E'        or (p_b = ''t30'' and ma.joined - ma.first_date <= 30) or (p_b = ''t90'' and ma.joined - ma.first_date between 31 and 90)\n'
                 || E'        or (p_b = ''t365'' and ma.joined - ma.first_date between 91 and 365) or (p_b = ''t365p'' and ma.joined - ma.first_date > 365)\n'
                 || E'        or (p_b = ''expiring30'' and ma.valid_till between current_date and current_date + 30)\n'
                 || E'        or (p_b = ''expiring90'' and ma.valid_till between current_date and current_date + 90)\n'
                 || E'        or (p_b = ''term_over_renewed'' and ma.joined + interval ''12 months'' <= current_date and ma.terms > 1)\n'
                 || E'        or (p_b = ''term_over_not'' and ma.joined + interval ''12 months'' <= current_date and ma.terms = 1)\n'
                 || E'        or (p_b = ''ending'' and date_trunc(''month'', ma.valid_till)::date = p_from)\n'
                 || E'        or (p_b like ''ssbatch:%'' and ma.source = ''ss'' and ma.ss_batch::text = substring(p_b from 9)))\n'
                 || E'    union all\n    select g.lead_id, g.d, g.amount, case when g.is_new');
    if position('mgmt_maa_members' in d) = 0 then raise exception 'mgmt_report_people: text not found'; end if;
    execute d;
  end if;
end $$;

