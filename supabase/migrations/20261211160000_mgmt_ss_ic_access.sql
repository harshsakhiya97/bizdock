-- Sampann Sadhana: Inner Circle members who had Inner Circle when a batch started (Inner Circle gives the batches for free on TagMango)
create or replace function private.mgmt_ss_ic(p_tenant uuid)
returns table(batch int, lead_id uuid, paid boolean, joined date, valid_till date, linked boolean)
language sql stable security definer set search_path to '' as $$
  with w as (select * from private.mgmt_batch_windows(p_tenant, 'ss')),
  ic as (select * from private.mgmt_ic_members(p_tenant)),
  b as (select distinct r.batch, r.lead_id from private.mgmt_batch_rows(p_tenant, 'ss') r),
  tc as (select (regexp_match(c.title, '^Batch (\d+)'))[1]::int batch,
                bool_or(exists (select 1 from public.tm_course_services s join public.products p on p.id = s.product_id
                                 where s.course_id = c.id and p.course_group = 'Inner Circle')) has_ic
           from public.tm_courses c where c.tenant_id = p_tenant and c.title ~ '^Batch \d+' group by 1)
  select w.batch, ic.lead_id, b.lead_id is not null, ic.joined, ic.valid_till, tc.has_ic
    from w join ic on ic.joined <= w.open_d and ic.valid_till >= w.open_d
    left join b on b.batch = w.batch and b.lead_id = ic.lead_id
    left join tc on tc.batch = w.batch
$$;

create or replace function public.mgmt_ss_ic(p_tenant uuid)
returns jsonb language plpgsql stable security definer set search_path to '' set statement_timeout to '60s' as $$
declare r jsonb;
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('batch', batch, 'ic', n, 'free', f, 'paid', p, 'linked', l) order by batch), '[]'::jsonb) into r
    from (select batch, count(*) n, count(*) filter (where not paid) f, count(*) filter (where paid) p, bool_or(linked) l
            from private.mgmt_ss_ic(p_tenant) group by batch) x;
  return r;
end $$;
grant execute on function public.mgmt_ss_ic(uuid) to authenticated;

-- people list: kind 'ssic', a = batch, b = 'free' | 'paid' | 'all'
do $$
declare d text := pg_get_functiondef('public.mgmt_report_people'::regproc);
        anchor text := '    union all
    select g.lead_id, g.d, g.amount, case when g.is_new';
begin
  if position(anchor in d) = 0 then raise exception 'anchor not found'; end if;
  d := replace(d, anchor, '    union all
    select si.lead_id, si.joined, null::numeric,
           ''Inner Circle from '' || to_char(si.joined, ''DD Mon YYYY'') || '' to '' || to_char(si.valid_till, ''DD Mon YYYY'')
             || case when si.paid then '' · also bought this batch / on a plan'' else '' · came free through Inner Circle'' end
      from private.mgmt_ss_ic(p_tenant) si
     where p_kind = ''ssic'' and si.batch = p_a::int
       and (coalesce(p_b, ''all'') = ''all'' or (p_b = ''free'' and not si.paid) or (p_b = ''paid'' and si.paid))
' || anchor);
  execute d;
end $$;
