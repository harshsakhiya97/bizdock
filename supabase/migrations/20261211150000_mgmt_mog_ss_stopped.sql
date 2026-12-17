-- Reports: people who were in Sampann Sadhana before their first Magic of Gratitude, and whether they came to any SS batch that started after it
create or replace function private.mgmt_mog_ss(p_tenant uuid)
returns table(lead_id uuid, fm date, n_before int, n_after int, last_before int)
language sql stable security definer set search_path to '' as $$
  with w as (select * from private.mgmt_batch_windows(p_tenant, 'ss')),
  b as (select r.lead_id, r.batch, w.open_d from private.mgmt_batch_rows(p_tenant, 'ss') r join w on w.batch = r.batch),
  mog as (
    select pu.lead_id, min(coalesce(pu.purchased_at::date, pu.purchase_date)) fm
      from public.purchases pu left join public.products pr on pr.id = pu.product_id
     where pu.tenant_id = p_tenant and pu.lead_id is not null and pu.status = 'active'
       and (pr.course_group = 'Magic of Gratitude' or (pr.id is null and pu.name ~* 'magic of gratitude'))
       and not (coalesce(pu.refund_amount, 0) > 0 and pu.refund_amount >= coalesce(pu.total_amount, 0))
     group by pu.lead_id)
  select m.lead_id, m.fm,
         (count(*) filter (where b.open_d < m.fm))::int,
         (count(*) filter (where b.open_d >= m.fm))::int,
         max(b.batch) filter (where b.open_d < m.fm)
    from mog m join b on b.lead_id = m.lead_id
   group by m.lead_id, m.fm
  having count(*) filter (where b.open_d < m.fm) > 0
$$;

create or replace function public.mgmt_mog_ss(p_tenant uuid)
returns jsonb language plpgsql stable security definer set search_path to '' set statement_timeout to '60s' as $$
declare r jsonb;
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  with x as (select * from private.mgmt_mog_ss(p_tenant)),
  m as (select to_char(fm, 'YYYY-MM') m, count(*) were, count(*) filter (where n_after > 0) continued, count(*) filter (where n_after = 0) stopped from x group by 1)
  select jsonb_build_object(
    'were', (select count(*) from x), 'stopped', (select count(*) from x where n_after = 0),
    'months', coalesce((select jsonb_agg(to_jsonb(m) order by m.m) from m), '[]'::jsonb)) into r;
  return r;
end $$;
grant execute on function public.mgmt_mog_ss(uuid) to authenticated;

-- people list: kind 'mss', a = month (YYYY-MM) or 'all', b = 'stopped' | 'continued' | 'all'
do $$
declare d text := pg_get_functiondef('public.mgmt_report_people'::regproc);
        anchor text := '    union all
    select g.lead_id, g.d, g.amount, case when g.is_new';
begin
  if position(anchor in d) = 0 then raise exception 'anchor not found'; end if;
  d := replace(d, anchor, '    union all
    select ms.lead_id, ms.fm, null::numeric,
           ''Magic of Gratitude on '' || to_char(ms.fm, ''DD Mon YYYY'') || '' · last SS batch before it: '' || ms.last_before
             || case when ms.n_after > 0 then '' · came to '' || ms.n_after || '' SS batch(es) since'' else '' · no SS batch since'' end
      from private.mgmt_mog_ss(p_tenant) ms
     where p_kind = ''mss'' and (coalesce(p_a, ''all'') = ''all'' or to_char(ms.fm, ''YYYY-MM'') = p_a)
       and (coalesce(p_b, ''all'') = ''all'' or (p_b = ''stopped'' and ms.n_after = 0) or (p_b = ''continued'' and ms.n_after > 0))
' || anchor);
  execute d;
end $$;

-- workflow report lists
do $$
declare d text := pg_get_functiondef('private.mgmt_list_args'::regproc);
        anchor text := '(''leads_never'', ''ld'', null, ''never'', null)';
begin
  if position(anchor in d) = 0 then raise exception 'anchor not found (args)'; end if;
  execute replace(d, anchor, anchor || ', (''mog_ss_stopped'', ''mss'', ''all'', ''stopped'', null)');
  d := pg_get_functiondef('private.mgmt_list_catalog'::regproc);
  anchor := '(''mog_loyal5'', ''Magic of Gratitude'', ''Loyal: 5 or more seasons''),';
  if position(anchor in d) = 0 then raise exception 'anchor not found (catalog)'; end if;
  execute replace(d, anchor, anchor || '
    (''mog_ss_stopped'', ''Magic of Gratitude'', ''Was in Sampann Sadhana before Magic of Gratitude, no SS batch since''),');
end $$;
