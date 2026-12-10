-- Reports: one product's buyers (first one: "VISION BOARD 2027"). Same purchase rules as the other reports:
-- active, course purchases, not revoked, not TagMango's free included services.
-- One row per buyer: first purchase date of the product, amount paid, and what they had bought from us before it.
create or replace function private.mgmt_product_buyers(p_tenant uuid, p_name text)
returns table (lead_id uuid, d date, amount numeric, is_new boolean, src text, had_ss boolean, had_dmm boolean, had_maa boolean,
               had_ic boolean, had_other boolean, had_pvb boolean, maa_now boolean)
language sql stable security definer set search_path = '' as $$
  with prod as (select pr.id from public.products pr where pr.tenant_id = p_tenant and pr.name = p_name),
  real as (
    select pu.lead_id, pu.product_id, pu.purchase_date, coalesce(pu.total_amount, 0) amount, pr.name, pr.course_group
      from public.purchases pu join public.products pr on pr.id = pu.product_id
     where pu.tenant_id = p_tenant and pu.status = 'active' and coalesce(pu.access_kind, 'course') = 'course'
       and coalesce(pu.notes, '') not ilike 'Included free on TagMango%' and pu.tm_revoked_at is null and pu.lead_id is not null),
  b as (select r.lead_id, min(r.purchase_date) d, sum(r.amount) amount from real r where r.product_id in (select id from prod) group by r.lead_id),
  bf as (
    select b.lead_id,
           bool_or(private.mgmt_prog_match('ss', r.name, r.course_group)) ss,
           bool_or(private.mgmt_prog_match('dmm', r.name, r.course_group)) dmm,
           bool_or(r.course_group = 'Academy') maa,
           bool_or(r.course_group = 'Inner Circle' or r.name ilike 'Inner Circle%') ic,
           bool_or(r.name = 'Power of Vision Board') pvb,
           bool_or(not (private.mgmt_prog_match('ss', r.name, r.course_group) or private.mgmt_prog_match('dmm', r.name, r.course_group)
                        or coalesce(r.course_group, '') in ('Academy', 'Inner Circle') or r.name ilike 'Inner Circle%' or r.name = 'Power of Vision Board')) other
      from b join real r on r.lead_id = b.lead_id and r.purchase_date < b.d and r.product_id not in (select id from prod)
     group by b.lead_id),
  sub_ic as (
    select distinct b.lead_id from b join public.subscriptions s on s.lead_id = b.lead_id and s.tenant_id = p_tenant and s.cancelled_at is null and s.start_date < b.d
      join public.subscription_plans sp on sp.id = s.plan_id and sp.name ilike 'Inner Circle%'),
  maa as (select m.lead_id from private.mgmt_maa_members(p_tenant) m where m.valid_till >= current_date)
  select b.lead_id, b.d, b.amount,
         bf.lead_id is null and si.lead_id is null,
         case when coalesce(bf.ic, false) or si.lead_id is not null then 'ic' when bf.maa then 'maa' when bf.ss then 'ss' when bf.dmm then 'dmm'
              when bf.lead_id is not null then 'other' else 'new' end,
         coalesce(bf.ss, false), coalesce(bf.dmm, false), coalesce(bf.maa, false), coalesce(bf.ic, false) or si.lead_id is not null,
         coalesce(bf.other, false), coalesce(bf.pvb, false), b.lead_id in (select maa.lead_id from maa)
    from b left join bf on bf.lead_id = b.lead_id left join sub_ic si on si.lead_id = b.lead_id
$$;
revoke all on function private.mgmt_product_buyers(uuid, text) from public, anon, authenticated;

create or replace function public.mgmt_product(p_tenant uuid, p_name text)
returns jsonb
language plpgsql stable security definer set search_path = '' set statement_timeout to '30s' as $$
declare res jsonb;
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  with x as (select * from private.mgmt_product_buyers(p_tenant, p_name))
  select jsonb_build_object(
    'today', current_date, 'name', p_name,
    'first', (select min(d) from x), 'last', (select max(d) from x),
    'buyers', (select count(*) from x), 'new', (select count(*) from x where is_new), 'old', (select count(*) from x where not is_new),
    'revenue', (select coalesce(sum(amount), 0) from x), 'paid', (select count(*) from x where amount > 0), 'free', (select count(*) from x where amount = 0),
    'src', (select jsonb_object_agg(s.k, (select count(*) from x where x.src = s.k)) from unnest(array['ic', 'maa', 'ss', 'dmm', 'other', 'new']) s(k)),
    'had_ss', (select count(*) from x where had_ss), 'had_dmm', (select count(*) from x where had_dmm), 'had_maa', (select count(*) from x where had_maa),
    'had_ic', (select count(*) from x where had_ic), 'had_pvb', (select count(*) from x where had_pvb),
    'maa_now', (select count(*) from x where maa_now), 'no_maa', (select count(*) from x where not maa_now),
    'last7', (select count(*) from x where d > current_date - 7),
    'days', coalesce((select jsonb_agg(jsonb_build_object('d', g.d, 'n', (select count(*) from x where x.d = g.d), 'amount', (select coalesce(sum(amount), 0) from x where x.d = g.d)) order by g.d)
                        from generate_series((select min(d) from x), greatest((select max(d) from x), current_date), interval '1 day') g0, lateral (select g0::date d) g), '[]'::jsonb))
    into res;
  return res;
end $$;
revoke all on function public.mgmt_product(uuid, text) from public, anon;
grant execute on function public.mgmt_product(uuid, text) to authenticated;

-- people list: kind 'product', p_a = product name, p_b = all | new | old | paid | free | src:<ic|maa|ss|dmm|other|new> |
-- had_ss | had_dmm | had_maa | had_ic | had_pvb | maa_now | no_maa | day (p_from)
do $$
declare d text;
begin
  d := pg_get_functiondef('public.mgmt_report_people(uuid,text,text,text,date,date)'::regprocedure);
  if position('mgmt_product_buyers' in d) = 0 then
    d := replace(d, E'    union all\n    select g.lead_id, g.d, g.amount, case when g.is_new',
                    E'    union all\n'
                 || E'    select pb.lead_id, pb.d, pb.amount,\n'
                 || E'           case when pb.is_new then ''First purchase from us'' else ''Bought before: '' || concat_ws('', '',\n'
                 || E'             case when pb.had_ic then ''Inner Circle'' end, case when pb.had_maa then ''MAA'' end, case when pb.had_ss then ''Sampann Sadhana'' end,\n'
                 || E'             case when pb.had_dmm then ''21 Days'' end, case when pb.had_pvb then ''Power of Vision Board'' end, case when pb.had_other then ''other courses'' end) end\n'
                 || E'             || case when pb.maa_now then '' · MAA active'' else '' · not in MAA'' end || case when pb.amount = 0 then '' · free'' else '''' end\n'
                 || E'      from private.mgmt_product_buyers(p_tenant, p_a) pb\n'
                 || E'     where p_kind = ''product'' and (\n'
                 || E'           p_b = ''all'' or (p_b = ''new'' and pb.is_new) or (p_b = ''old'' and not pb.is_new) or (p_b = ''paid'' and pb.amount > 0) or (p_b = ''free'' and pb.amount = 0)\n'
                 || E'        or (p_b like ''src:%'' and pb.src = substring(p_b from 5))\n'
                 || E'        or (p_b = ''had_ss'' and pb.had_ss) or (p_b = ''had_dmm'' and pb.had_dmm) or (p_b = ''had_maa'' and pb.had_maa) or (p_b = ''had_ic'' and pb.had_ic)\n'
                 || E'        or (p_b = ''had_pvb'' and pb.had_pvb) or (p_b = ''maa_now'' and pb.maa_now) or (p_b = ''no_maa'' and not pb.maa_now)\n'
                 || E'        or (p_b = ''day'' and pb.d = p_from))\n'
                 || E'    union all\n    select g.lead_id, g.d, g.amount, case when g.is_new');
    if position('mgmt_product_buyers' in d) = 0 then raise exception 'mgmt_report_people: text not found'; end if;
    execute d;
  end if;
end $$;
