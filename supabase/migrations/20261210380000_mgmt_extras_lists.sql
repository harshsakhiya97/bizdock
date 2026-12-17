-- People lists behind the new report numbers (public.mgmt_report_people, more kinds):
--  bx  (batch programs; p_a = 'ss:29' or 'ss'): failed | coupon | free | b1 | b2 | b3 | new_ltv | stay | overlap | loyal5 | loyal10
--  mx  (MAA purchases in month p_from): new | renew
--  icx (Inner Circle pending, by age): a1 | a2 | a3 | a4
--  rv  (p_a = ss6 | ss1 | maa | ic, money ending): r30 | r90
--  rx  (p_a = ss | maa | ic, month p_from): ok | no
--  gx  door:<course> | dormant | top20
--  px  (p_a = 'product|last year''s product'): full | discount | free | coupon | failed | prev_not
--  grx (p_a = group): failed | coupon | t1 | t2 | t3 | ep:<n> | epnext:<n>
--  ld  all | cust | never | src:<id|none> | srcc:<id|none> | m:<YYYY-MM> | mc:<YYYY-MM>
do $$
declare d text; add text;
begin
  d := pg_get_functiondef('public.mgmt_report_people(uuid,text,text,text,date,date)'::regprocedure);
  if position('mgmt_bx_people' in d) > 0 then return; end if;
  add := $q$
    union all
    select bp.lead_id, null::date, case when p_b = 'new_ltv' then bp.ltv else bp.single_amt end,
           case when p_b = 'new_ltv' then 'New in this batch · spent with us so far' when p_b in ('loyal5', 'loyal10') then bp.nbatches || ' batches'
                else coalesce('Paid ₹' || to_char(bp.single_amt, 'FM99,99,999'), 'On their edition') || coalesce(' · coupon ' || bp.coupon, '') end
      from (select distinct on (x.lead_id) x.* from private.mgmt_bx_people(p_tenant, split_part(p_a, ':', 1)) x
             where p_kind = 'bx' and p_b <> 'failed'
               and (p_b in ('loyal5', 'loyal10') or x.batch = nullif(split_part(p_a, ':', 2), '')::int)
             order by x.lead_id, x.batch desc) bp
     where p_kind = 'bx' and (
           (p_b = 'coupon' and bp.coupon is not null) or (p_b = 'free' and bp.single_amt = 0)
        or (p_b = 'b1' and bp.single_amt > 0 and bp.single_amt < 100) or (p_b = 'b2' and bp.single_amt >= 100 and bp.single_amt < 500) or (p_b = 'b3' and bp.single_amt >= 500)
        or (p_b = 'new_ltv' and bp.is_new) or (p_b = 'stay' and bp.is_new and bp.stay) or (p_b = 'overlap' and bp.overlap)
        or (p_b = 'loyal5' and bp.nbatches >= 5) or (p_b = 'loyal10' and bp.nbatches >= 10))
    union all
    select bf.lead_id, bf.d, bf.amount, 'Tried to buy, did not'
      from private.mgmt_bx_failed(p_tenant, split_part(p_a, ':', 1)) bf
     where p_kind = 'bx' and p_b = 'failed' and bf.batch = nullif(split_part(p_a, ':', 2), '')::int
    union all
    select mp.lead_id, mp.d, mp.amount, case when mp.is_first then 'First MAA purchase' else 'Renewal' end
      from private.mgmt_maa_purch(p_tenant) mp
     where p_kind = 'mx' and date_trunc('month', mp.d)::date = p_from and ((p_b = 'new' and mp.is_first) or (p_b = 'renew' and not mp.is_first))
    union all
    select im.lead_id, im.joined, im.billed - im.paid, 'Joined ' || to_char(im.joined, 'DD Mon YYYY') || ' · pending ₹' || to_char(im.billed - im.paid, 'FM99,99,99,999')
      from private.mgmt_ic_members(p_tenant) im
     where p_kind = 'icx' and im.billed > im.paid and (
           (p_b = 'a1' and current_date - im.joined <= 30) or (p_b = 'a2' and current_date - im.joined between 31 and 90)
        or (p_b = 'a3' and current_date - im.joined between 91 and 180) or (p_b = 'a4' and current_date - im.joined > 180))
    union all
    select rv.lead_id, rv.ends, rv.value, 'Ends ' || to_char(rv.ends, 'DD Mon YYYY')
      from private.mgmt_renew_value(p_tenant) rv
     where p_kind = 'rv' and rv.prog = p_a and ((p_b = 'r30' and rv.ends <= current_date + 30) or (p_b = 'r90' and rv.ends <= current_date + 90))
    union all
    select rt.lead_id, rt.m, null::numeric, case when rt.ok then 'Renewed / came back' else 'Did not renew' end
      from private.mgmt_renew_trend(p_tenant) rt
     where p_kind = 'rx' and rt.prog = p_a and rt.m = p_from and ((p_b = 'ok' and rt.ok) or (p_b = 'no' and not rt.ok))
    union all
    select cu.lead_id, case when p_b = 'dormant' then cu.last_d else cu.first_d end, cu.spend,
           'First: ' || cu.door || ' · last bought ' || to_char(cu.last_d, 'DD Mon YYYY') || ' · ' || cu.n || ' purchases'
      from (select x.* from private.mgmt_customers(p_tenant) x where p_kind = 'gx'
             order by case when p_b = 'top20' then x.spend end desc nulls last limit case when p_b = 'top20' then 20 end) cu
     where p_kind = 'gx' and (
           (p_b like 'door:%' and private.mgmt_door(cu.door) = substring(p_b from 6)) or (p_b = 'dormant' and cu.last_d < current_date - 180) or p_b = 'top20')
    union all
    select pq.lead_id, pq.d, pq.amount, pq.info from (
      select r.lead_id, min(r.d) d, sum(r.amount) amount, coalesce('coupon ' || string_agg(r.coupon, ', '), '') info
        from private.mgmt_real(p_tenant) r
       where p_kind = 'px' and p_b in ('full', 'discount', 'free', 'coupon') and r.name = split_part(p_a, '|', 1) group by r.lead_id) pq
     where p_kind = 'px' and (
           (p_b = 'full' and pq.amount >= private.mgmt_full_price(p_tenant, split_part(p_a, '|', 1)) - 1)
        or (p_b = 'discount' and pq.amount > 0 and pq.amount < private.mgmt_full_price(p_tenant, split_part(p_a, '|', 1)) - 1)
        or (p_b = 'free' and pq.amount = 0) or (p_b = 'coupon' and pq.info <> ''))
    union all
    select c.lead_id, max((c.attempted_at at time zone 'Asia/Kolkata')::date), max(c.amount), 'Tried to buy, did not'
      from public.course_checkouts c join public.products pr on pr.id = c.product_id
     where p_kind = 'px' and p_b = 'failed' and c.tenant_id = p_tenant and pr.name = split_part(p_a, '|', 1) and c.lead_id is not null
       and c.lead_id not in (select r.lead_id from private.mgmt_real(p_tenant) r where r.name = split_part(p_a, '|', 1))
     group by c.lead_id
    union all
    select r.lead_id, max(r.d), sum(r.amount), 'Bought ' || split_part(p_a, '|', 2) || ', not ' || split_part(p_a, '|', 1) || ' yet'
      from private.mgmt_real(p_tenant) r
     where p_kind = 'px' and p_b = 'prev_not' and r.name = split_part(p_a, '|', 2)
       and r.lead_id not in (select r2.lead_id from private.mgmt_real(p_tenant) r2 where r2.name = split_part(p_a, '|', 1))
     group by r.lead_id
    union all
    select gr.lead_id, min(gr.d), sum(gr.amount), string_agg(gr.name || coalesce(' · coupon ' || gr.coupon, ''), ', ')
      from (select r.*, max(r.d) over (partition by r.name) last_d, substring(r.name from '(?i)Episode\s+(\d+)')::int ep
              from private.mgmt_real(p_tenant) r where p_kind = 'grx' and p_b <> 'failed' and private.mgmt_group_match(p_a, r.name, r.course_group)) gr
     where p_kind = 'grx' and (
           (p_b = 'coupon' and gr.coupon is not null) or (p_b = 't1' and gr.last_d - gr.d <= 7) or (p_b = 't2' and gr.last_d - gr.d between 8 and 30)
        or (p_b = 't3' and gr.last_d - gr.d > 30) or (p_b like 'ep:%' and gr.ep = substring(p_b from 4)::int)
        or (p_b like 'epnext:%' and gr.ep = substring(p_b from 8)::int and exists (
             select 1 from private.mgmt_real(p_tenant) r3 where r3.lead_id = gr.lead_id and private.mgmt_group_match(p_a, r3.name, r3.course_group)
                and substring(r3.name from '(?i)Episode\s+(\d+)')::int = substring(p_b from 8)::int + 1)))
     group by gr.lead_id
    union all
    select c.lead_id, max((c.attempted_at at time zone 'Asia/Kolkata')::date), max(c.amount), 'Tried to buy ' || string_agg(distinct pr.name, ', ') || ', did not'
      from public.course_checkouts c join public.products pr on pr.id = c.product_id
     where p_kind = 'grx' and p_b = 'failed' and c.tenant_id = p_tenant and c.lead_id is not null and private.mgmt_group_match(p_a, pr.name, pr.course_group)
       and not exists (select 1 from private.mgmt_real(p_tenant) r where r.lead_id = c.lead_id and r.product_id = c.product_id)
     group by c.lead_id
    union all
    select lr.lead_id, lr.created, null::numeric, lr.source || case when lr.is_customer then ' · customer since ' || to_char(lr.first_d, 'DD Mon YYYY') else ' · never bought' end
      from private.mgmt_lead_rows(p_tenant) lr
     where p_kind = 'ld' and (
           p_b = 'all' or (p_b = 'cust' and lr.is_customer) or (p_b = 'never' and not lr.is_customer)
        or (p_b like 'src:%' and coalesce(lr.source_id::text, 'none') = substring(p_b from 5))
        or (p_b like 'srcc:%' and lr.is_customer and coalesce(lr.source_id::text, 'none') = substring(p_b from 6))
        or (p_b like 'm:%' and to_char(lr.created, 'YYYY-MM') = substring(p_b from 3))
        or (p_b like 'mc:%' and lr.is_customer and to_char(lr.created, 'YYYY-MM') = substring(p_b from 4)))
$q$;
  d := replace(d, E'    union all\n    select g.lead_id, g.d, g.amount, case when g.is_new', add || E'    union all\n    select g.lead_id, g.d, g.amount, case when g.is_new');
  if position('mgmt_bx_people' in d) = 0 then raise exception 'mgmt_report_people: text not found'; end if;
  execute d;
end $$;
