-- Sampann Sadhana: registrations of a batch by kind — single-batch purchases, and 6-month / 1-year editions bought to start at that batch
-- (an edition's purchase date falls in the sale window of the batch it starts with). Adds a function and a 'reg' part per batch.
create or replace function private.mgmt_ss_reg(p_tenant uuid)
returns table (batch int, lead_id uuid, via text, reg_date date)
language sql stable security definer set search_path = '' as $$
  select x.batch, x.lead_id, x.via, x.reg_date from private.mgmt_ss(p_tenant) x where x.via = 'batch'
  union all
  select s.start_batch, s.lead_id, case when sp.months >= 12 then '1y' else '6m' end, s.start_date
    from public.subscriptions s join public.subscription_plans sp on sp.id = s.plan_id
   where s.tenant_id = p_tenant and sp.series_group = 'Sampann Sadhana' and s.cancelled_at is null and s.start_batch is not null
$$;
revoke all on function private.mgmt_ss_reg(uuid) from public, anon, authenticated;

create or replace function public.mgmt_sampann(p_tenant uuid)
returns jsonb
language plpgsql stable security definer set search_path = '' set statement_timeout to '30s' as $$
declare res jsonb;
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  with
  x as (select * from private.mgmt_ss(p_tenant)),
  pe as (select * from private.mgmt_people(p_tenant)),
  w as (
    select batch, percentile_disc(0.005) within group (order by reg_date) open_d, max(reg_date) last_d
      from x where via = 'batch' group by batch),
  w2 as (select batch, open_d, last_d, (lead(open_d) over (order by batch) - 1) close_d from w),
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
           count(*) filter (where pe.academy_first is not null) academy_n,
           count(*) filter (where not coalesce(pe.other_course, false)) only_ss
      from part p left join pe on pe.lead_id = p.lead_id left join w2 on w2.batch = p.batch
      left join part q on q.batch = p.batch - 1 and q.lead_id = p.lead_id
     group by p.batch),
  dr as (
    select p.batch + 1 batch, count(*) dropped from part p
      left join part q on q.batch = p.batch + 1 and q.lead_id = p.lead_id
     where q.lead_id is null and p.batch < (select max(batch) from part)
     group by p.batch),
  regs as (select * from private.mgmt_ss_reg(p_tenant)),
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
      'new', ps.new_n, 'returning', ps.participants - ps.new_n, 'from_prev', ps.from_prev, 'dropped', coalesce(dr.dropped, 0),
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
