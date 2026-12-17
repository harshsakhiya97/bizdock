-- Sampann Sadhana batch detail (Shyam, 9 Dec): "came from the last batch" and "did not continue" split into single batch / edition,
-- only-Sampann-Sadhana split into new / earlier batches, the new people's registrations week by week and in the last 3 days,
-- and the Academy course names in the Academy members list.
create or replace function public.mgmt_sampann(p_tenant uuid)
returns jsonb
language plpgsql stable security definer set search_path = '' set statement_timeout to '30s' as $$
declare res jsonb;
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  with
  x as (select * from private.mgmt_ss(p_tenant)),
  pe as (select * from private.mgmt_people(p_tenant)),
  w2 as (select * from private.mgmt_ss_windows(p_tenant)),
  part as (
    select x.batch, x.lead_id, min(x.via) filter (where x.via = 'batch') single, bool_or(x.via = '6m') e6, bool_or(x.via = '1y') e1
      from x group by x.batch, x.lead_id),
  ps as (
    select p.batch,
           count(*) participants,
           count(*) filter (where p.single is not null) single_n,
           count(*) filter (where p.single is null and p.e6) e6_n,
           count(*) filter (where p.single is null and p.e1) e1_n,
           count(*) filter (where pe.first_date >= w2.open_d) new_n,
           count(*) filter (where q.lead_id is not null) from_prev,
           count(*) filter (where q.lead_id is not null and p.single is not null) from_prev_single,
           count(*) filter (where q.lead_id is not null and p.single is null) from_prev_edition,
           count(*) filter (where not coalesce(pe.other_course, false) and pe.first_date >= w2.open_d) only_ss_new,
           count(*) filter (where pe.academy_first is not null) academy_n,
           count(*) filter (where not coalesce(pe.other_course, false)) only_ss
      from part p left join pe on pe.lead_id = p.lead_id left join w2 on w2.batch = p.batch
      left join part q on q.batch = p.batch - 1 and q.lead_id = p.lead_id
     group by p.batch),
  dr as (
    select p.batch + 1 batch, count(*) dropped,
           count(*) filter (where not (p.e6 or p.e1)) dropped_single, count(*) filter (where p.e6 or p.e1) dropped_edition from part p
      left join part q on q.batch = p.batch + 1 and q.lead_id = p.lead_id
     where q.lead_id is null and p.batch < (select max(batch) from part)
     group by p.batch),
  regs as (select * from private.mgmt_ss_reg(p_tenant)),
  -- the batch's new people (first purchase ever in this batch's window): when they registered, and how (single / edition)
  nr as (
    select r.batch, r.lead_id, min(r.reg_date) d, (array_agg(r.via order by r.reg_date))[1] via
      from regs r join w2 on w2.batch = r.batch join pe on pe.lead_id = r.lead_id
     where pe.first_date >= w2.open_d group by r.batch, r.lead_id),
  nw as (
    select nr.batch, nr.via, greatest(nr.d - w2.open_d, 0) / 7 wk, count(*) c
      from nr join w2 on w2.batch = nr.batch group by 1, 2, 3),
  tt as (
    select r.batch, r.via, count(*) n,
           count(*) filter (where r.reg_date - w2.open_d between 0 and 9) d1,
           count(*) filter (where r.reg_date - w2.open_d between 10 and 19) d2,
           count(*) filter (where r.reg_date - w2.open_d >= 20 and (w2.close_d is null or r.reg_date <= w2.close_d)) d3,
           count(*) filter (where r.reg_date < w2.open_d) early,
           count(*) filter (where r.reg_date - w2.open_d between 0 and 2) first3,
           count(*) filter (where w2.close_d is not null and r.reg_date between w2.close_d - 2 and w2.close_d) last3,
           count(*) filter (where w2.close_d is not null and r.reg_date > w2.close_d) after_close,
           jsonb_build_array(
             count(*) filter (where least(greatest(r.reg_date - w2.open_d, 0) / 7, 4) = 0),
             count(*) filter (where least(greatest(r.reg_date - w2.open_d, 0) / 7, 4) = 1),
             count(*) filter (where least(greatest(r.reg_date - w2.open_d, 0) / 7, 4) = 2),
             count(*) filter (where least(greatest(r.reg_date - w2.open_d, 0) / 7, 4) = 3),
             count(*) filter (where least(greatest(r.reg_date - w2.open_d, 0) / 7, 4) = 4)) weeks
      from regs r join w2 on w2.batch = r.batch group by r.batch, r.via),
  t as (
    select x.batch, sum(x.amount) revenue,
           count(*) filter (where x.reg_date - w2.open_d between 0 and 9) d1,
           count(*) filter (where x.reg_date - w2.open_d between 10 and 19) d2,
           count(*) filter (where x.reg_date - w2.open_d >= 20 and (w2.close_d is null or x.reg_date <= w2.close_d)) d3,
           count(*) filter (where x.reg_date < w2.open_d) early,
           count(*) filter (where x.reg_date - w2.open_d between 0 and 2) first3,
           count(*) filter (where w2.close_d is not null and x.reg_date between w2.close_d - 2 and w2.close_d) last3,
           count(*) filter (where w2.close_d is not null and x.reg_date > w2.close_d) after_close,
           array(select count(*) filter (where least(greatest(x2.reg_date - w2.open_d, 0) / 7, 4) = g) from generate_series(0, 4) g, x x2
                  where x2.batch = x.batch and x2.via = 'batch' group by g order by g) weeks,
           array(select count(*) filter (where x2.reg_date - w2.open_d <= g) from generate_series(0, 34) g, x x2
                  where x2.batch = x.batch and x2.via = 'batch' group by g order by g) cum
      from x join w2 on w2.batch = x.batch where x.via = 'batch' group by x.batch, w2.open_d, w2.close_d)
  select jsonb_build_object(
    'today', current_date,
    'batches', coalesce(jsonb_agg(jsonb_build_object(
      'batch', w2.batch, 'open', w2.open_d, 'close', w2.close_d, 'last_sale', w2.last_d,
      'participants', ps.participants, 'single', ps.single_n, 'e6', ps.e6_n, 'e1', ps.e1_n,
      'new', ps.new_n, 'returning', ps.participants - ps.new_n, 'from_prev', ps.from_prev,
      'from_prev_single', ps.from_prev_single, 'from_prev_edition', ps.from_prev_edition,
      'dropped', coalesce(dr.dropped, 0), 'dropped_single', coalesce(dr.dropped_single, 0), 'dropped_edition', coalesce(dr.dropped_edition, 0),
      'only_ss_new', ps.only_ss_new,
      'nweeks', (coalesce(w2.close_d, current_date) - w2.open_d) / 7 + 1,
      'newreg', coalesce((select jsonb_object_agg(z.via, jsonb_build_object('n', z.n, 'last3', z.last3, 'weeks', z.wk)) from (
          select nr.via, count(*) n,
                 count(*) filter (where w2.close_d is not null and nr.d between w2.close_d - 2 and w2.close_d) last3,
                 (select jsonb_object_agg(nw.wk::text, nw.c) from nw where nw.batch = nr.batch and nw.via = nr.via) wk
            from nr where nr.batch = w2.batch group by nr.batch, nr.via) z), '{}'::jsonb),
      'academy', ps.academy_n, 'only_ss', ps.only_ss, 'revenue', coalesce(t.revenue, 0),
      'd1', t.d1, 'd2', t.d2, 'd3', t.d3, 'early', t.early, 'first3', t.first3, 'last3', t.last3, 'after_close', t.after_close,
      'weeks', to_jsonb(t.weeks), 'cum', to_jsonb(t.cum),
      'reg', coalesce((select jsonb_object_agg(tt.via, jsonb_build_object('n', tt.n, 'd1', tt.d1, 'd2', tt.d2, 'd3', tt.d3, 'early', tt.early,
               'first3', tt.first3, 'last3', tt.last3, 'after_close', tt.after_close, 'weeks', tt.weeks)) from tt where tt.batch = w2.batch), '{}'::jsonb)
      ) order by w2.batch), '[]'::jsonb))
    into res
    from w2 join ps on ps.batch = w2.batch left join dr on dr.batch = w2.batch left join t on t.batch = w2.batch;
  return res;
end $$;

create or replace function public.mgmt_report_people(p_tenant uuid, p_kind text, p_a text default null, p_b text default null, p_from date default null, p_to date default null)
returns table (lead_id uuid, name text, phone text, email text, d date, amount numeric, info text)
language plpgsql stable security definer set search_path = '' set statement_timeout to '30s' as $$
declare
  v_batch int := case when p_kind = 'ss' then p_a::int end;
  v_month date := case when p_kind = 'growth' then to_date(p_a, 'YYYY-MM') end;
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  return query
  with r as (
    -- Sampann Sadhana batch: p_a = batch, p_b = all | single | e6 | e1 | new | returning | from_prev | dropped | academy | only_ss
    select q.lead_id, q.d, q.amount, q.info from (
      with x as (select * from private.mgmt_ss(p_tenant) where p_kind = 'ss' and batch in (v_batch, v_batch - 1)),
      pe as (select * from private.mgmt_people(p_tenant) where p_kind = 'ss'),
      op as (select w.open_d o from private.mgmt_ss_windows(p_tenant) w where p_kind = 'ss' and w.batch = v_batch),
      cur as (select x.lead_id, min(x.reg_date) d, sum(x.amount) amount, string_agg(distinct case x.via when 'batch' then 'Batch' when '6m' then '6-month edition' else '1-year edition' end, ', ') info,
                     bool_or(x.via = 'batch') single, bool_or(x.via = '6m') e6, bool_or(x.via = '1y') e1 from x where batch = v_batch group by x.lead_id),
      prv as (select x.lead_id, max(x.reg_date) d, bool_or(x.via <> 'batch') ed from x where batch = v_batch - 1 group by x.lead_id)
      select c.lead_id, c.d, c.amount,
             case when p_b = 'academy' then (
               select 'Academy: ' || string_agg(distinct pr.name, ', ') from public.purchases pu join public.products pr on pr.id = pu.product_id
                where pu.tenant_id = p_tenant and pu.lead_id = c.lead_id and pu.status = 'active' and pr.course_group = 'Academy')
               else c.info end
        from cur c left join pe on pe.lead_id = c.lead_id
       where p_b = 'all' or (p_b = 'single' and c.single) or (p_b = 'e6' and c.e6 and not c.single) or (p_b = 'e1' and c.e1 and not c.single)
          or (p_b = 'new' and pe.first_date >= (select o from op)) or (p_b = 'returning' and not (pe.first_date >= (select o from op)))
          or (p_b = 'from_prev' and c.lead_id in (select prv.lead_id from prv))
          or (p_b = 'from_prev_single' and c.single and c.lead_id in (select prv.lead_id from prv))
          or (p_b = 'from_prev_edition' and not c.single and c.lead_id in (select prv.lead_id from prv))
          or (p_b = 'only_ss_new' and not coalesce(pe.other_course, false) and pe.first_date >= (select o from op))
          or (p_b = 'only_ss_old' and not coalesce(pe.other_course, false) and not (pe.first_date >= (select o from op)))
          or (p_b = 'academy' and pe.academy_first is not null) or (p_b = 'only_ss' and not coalesce(pe.other_course, false))
      union all
      select v.lead_id, v.d, 0,
             case when v.ed then 'Edition ended with Batch ' || (v_batch - 1) else 'Bought Batch ' || (v_batch - 1) || ', not Batch ' || v_batch end
        from prv v
       where (p_b = 'dropped' or (p_b = 'dropped_single' and not v.ed) or (p_b = 'dropped_edition' and v.ed))
         and v.lead_id not in (select cur.lead_id from cur)
    ) q where p_kind = 'ss'
    union all
    -- Academy / Inner Circle: p_a = all | active | expired | expiring30 | expiring60 | renewed | due | overdue | joined | ending (p_b = YYYY-MM)
    select mm.lead_id, mm.valid_till, mm.amount,
           'Joined ' || to_char(mm.joined, 'DD Mon YYYY') || ' · valid till ' || to_char(mm.valid_till, 'DD Mon YYYY')
             || case when mm.terms > 1 then ' · ' || mm.terms || ' terms' else '' end
             || case when mm.due_amount > 0 then ' · due ₹' || to_char(mm.due_amount, 'FM99,99,999') || coalesce(' on ' || to_char(mm.due_on, 'DD Mon'), '') else '' end
      from (
        select a.lead_id, a.joined, a.valid_till, a.purchases terms, a.revenue amount, null::date due_on, 0::numeric due_amount from private.mgmt_academy(p_tenant) a where p_kind = 'academy'
        union all
        select i.lead_id, i.joined, i.valid_till, i.terms, i.amount, i.due_on, i.due_amount from private.mgmt_inner(p_tenant) i where p_kind = 'inner') mm
     where p_kind in ('academy', 'inner') and (
           p_a = 'all' or (p_a = 'active' and mm.valid_till >= current_date) or (p_a = 'expired' and mm.valid_till < current_date)
        or (p_a = 'expiring30' and mm.valid_till between current_date and current_date + 30)
        or (p_a = 'expiring60' and mm.valid_till between current_date and current_date + 60)
        or (p_a = 'renewed' and mm.terms > 1) or (p_a = 'due' and mm.due_amount > 0) or (p_a = 'overdue' and mm.due_amount > 0 and mm.due_on < current_date)
        or (p_a = 'joined' and to_char(mm.joined, 'YYYY-MM') = p_b) or (p_a = 'ending' and to_char(mm.valid_till, 'YYYY-MM') = p_b))
    union all
    -- Expired & renewals for Sampann Sadhana editions: p_a = ss, p_b = ended | came_back | not_back | ending30 | active | month YYYY-MM
    select s.lead_id, s.end_date, null::numeric, s.plan || ' · ended ' || to_char(s.end_date, 'DD Mon YYYY')
             || coalesce(' · back on ' || to_char(s.renewed_on, 'DD Mon YYYY'), '')
      from private.mgmt_ss_subs(p_tenant) s
     where p_kind = 'expiry' and p_a = 'ss' and (
           (p_b = 'ended' and s.end_date < current_date)
        or (p_b = 'came_back' and s.end_date < current_date and (s.renewed_on is not null or s.lead_id in (select z.lead_id from private.mgmt_ss_subs(p_tenant) z where z.end_date >= current_date)))
        or (p_b = 'not_back' and s.end_date < current_date and s.renewed_on is null and s.lead_id not in (select z.lead_id from private.mgmt_ss_subs(p_tenant) z where z.end_date >= current_date))
        or (p_b = 'ending30' and s.end_date between current_date and current_date + 30)
        or (p_b = 'active' and s.end_date >= current_date)
        or (p_b ~ '^\d{4}-\d{2}$' and to_char(s.end_date, 'YYYY-MM') = p_b))
    union all
    -- Upgrade to Academy: p_a = course key (null = all), p_b = all | upgraded | open | called | open_not_called
    select u.lead_id, u.bought_on, u.amount, u.key || coalesce(' · Academy on ' || to_char(u.upgraded_on, 'DD Mon YYYY'), '') || case when u.called then ' · called' else ' · not called' end
      from private.mgmt_upgrade(p_tenant, p_from, p_to) u
     where p_kind = 'upgrade' and (p_a is null or u.key = p_a) and (
           p_b = 'all' or (p_b = 'upgraded' and u.upgraded_on is not null) or (p_b = 'open' and u.upgraded_on is null)
        or (p_b = 'called' and u.called) or (p_b = 'open_not_called' and u.upgraded_on is null and not u.called))
    union all
    -- Growth: p_a = YYYY-MM, p_b = all | new | repeat
    select g.lead_id, g.d, g.amount, case when g.is_new then 'First purchase this month' else 'Bought before' end from (
      select pu.lead_id, min(pu.purchase_date) d, sum(pu.total_amount) amount, date_trunc('month', min(pe.first_date))::date = v_month is_new
        from public.purchases pu join private.mgmt_people(p_tenant) pe on pe.lead_id = pu.lead_id
       where p_kind = 'growth' and pu.tenant_id = p_tenant and pu.status = 'active' and coalesce(pu.access_kind, 'course') = 'course'
         and pu.purchase_date >= v_month and pu.purchase_date < (v_month + interval '1 month')::date
       group by pu.lead_id) g
     where p_kind = 'growth' and (p_b = 'all' or (p_b = 'new' and g.is_new) or (p_b = 'repeat' and not g.is_new))
  )
  select r.lead_id, trim(coalesce(l.first_name, '') || ' ' || coalesce(l.last_name, '')), l.phone, l.email, r.d, r.amount, r.info
    from r join public.leads l on l.id = r.lead_id and l.tenant_id = p_tenant
   order by r.d desc nulls last
   limit 5000;
end $$;
