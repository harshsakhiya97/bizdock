-- Sampann Sadhana window end = the last PAID single-batch registration (a ₹0 coupon / given access, e.g. on 7 Dec for Batch 29,
-- doesn't stretch the window); the window start falls back to the first paid registration too. ₹0 entries still count as participants.
create or replace function private.mgmt_ss_windows(p_tenant uuid)
returns table (batch int, open_d date, last_d date, close_d date)
language sql stable security definer set search_path = '' as $$
  with r as (
    select x.batch,
           coalesce(min(x.reg_date) filter (where x.amount > 0), min(x.reg_date)) first_d,
           coalesce(max(x.reg_date) filter (where x.amount > 0), max(x.reg_date)) last_d
      from private.mgmt_ss(p_tenant) x where x.via = 'batch' group by x.batch),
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
