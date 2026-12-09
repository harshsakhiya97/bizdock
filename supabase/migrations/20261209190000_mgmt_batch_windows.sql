-- Sampann Sadhana: each batch's sale window = from the day its service was made on TagMango (products.tm_meta.created_at, IST;
-- else its first registration) to its last single-batch registration. The newest batch is still open (no end yet).
create or replace function private.mgmt_ss_windows(p_tenant uuid)
returns table (batch int, open_d date, last_d date, close_d date)
language sql stable security definer set search_path = '' as $$
  with r as (
    select x.batch, min(x.reg_date) first_d, max(x.reg_date) last_d from private.mgmt_ss(p_tenant) x where x.via = 'batch' group by x.batch),
  pc as (
    select substring(pr.name from '^\s*Batch\s+(\d+)')::int batch,
           min(((pr.tm_meta->>'created_at')::timestamptz at time zone 'Asia/Kolkata')::date) made
      from public.products pr
     where pr.tenant_id = p_tenant and pr.course_group = 'Sampann Sadhana' and pr.name ~* '^\s*Batch\s+\d+' and pr.tm_meta ? 'created_at'
     group by 1)
  select r.batch, least(coalesce(pc.made, r.first_d), r.first_d), r.last_d,
         case when r.batch < (select max(batch) from r) then r.last_d end
    from r left join pc on pc.batch = r.batch
$$;
revoke all on function private.mgmt_ss_windows(uuid) from public, anon, authenticated;

-- use these windows in the Sampann Sadhana report and its people lists (in place of the guessed window)
do $$
declare d text;
begin
  d := pg_get_functiondef('public.mgmt_sampann(uuid)'::regprocedure);
  if position('mgmt_ss_windows' in d) = 0 then
    d := replace(d, E'  w as (\n    select batch, percentile_disc(0.005) within group (order by reg_date) open_d, max(reg_date) last_d\n      from x where via = ''batch'' group by batch),\n  w2 as (select batch, open_d, last_d, (lead(open_d) over (order by batch) - 1) close_d from w),',
                    '  w2 as (select * from private.mgmt_ss_windows(p_tenant)),');
    if position('mgmt_ss_windows' in d) = 0 then raise exception 'mgmt_sampann: window text not found'; end if;
    execute d;
  end if;
  d := pg_get_functiondef('public.mgmt_report_people(uuid,text,text,text,date,date)'::regprocedure);
  if position('mgmt_ss_windows' in d) = 0 then
    d := replace(d, 'op as (select percentile_disc(0.005) within group (order by reg_date) o from x where batch = v_batch and via = ''batch''),',
                    'op as (select w.open_d o from private.mgmt_ss_windows(p_tenant) w where p_kind = ''ss'' and w.batch = v_batch),');
    if position('mgmt_ss_windows' in d) = 0 then raise exception 'mgmt_report_people: window text not found'; end if;
    execute d;
  end if;
end $$;
