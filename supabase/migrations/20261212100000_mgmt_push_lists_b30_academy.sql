-- Campaign lists (12–13 Dec 2026 sessions): kind 'push'
--   b = 'b30_push'   : in Sampann Sadhana Batch 29 (incl. Inner Circle free access) or an active Academy (MAA) member, and not registered in Batch 30
--   b = 'b30_no_maa' : registered in Batch 30, no active Academy (MAA) membership
-- People leave these lists by themselves (register Batch 30 / join MAA), so report-list workflows stop for them.
create or replace function private.mgmt_push_people(p_tenant uuid, p_which text)
returns table(lead_id uuid, info text)
language sql stable security definer set search_path to '' as $$
  with br as (select r.batch, r.lead_id from private.mgmt_batch_rows(p_tenant, 'ss') r where r.batch in (29, 30)),
  b29 as (select distinct x.lead_id from br x where x.batch = 29),
  b30 as (select distinct x.lead_id from br x where x.batch = 30),
  ic29 as (select si.lead_id from private.mgmt_ss_ic(p_tenant) si where si.batch = 29),
  maa as (select distinct m.lead_id from private.mgmt_maa_members(p_tenant) m where m.valid_till >= current_date)
  select p.lead_id,
         concat_ws(' + ', case when p.lead_id in (select lead_id from b29) then 'Batch 29' end,
                          case when p.lead_id in (select lead_id from ic29) then 'Inner Circle' end,
                          case when p.lead_id in (select lead_id from maa) then 'Academy' end) || ' · not in Batch 30'
    from (select lead_id from b29 union select lead_id from ic29 union select lead_id from maa) p
   where p_which = 'b30_push' and p.lead_id not in (select lead_id from b30)
  union all
  select b.lead_id, 'Batch 30 · no active Academy'
    from b30 b
   where p_which = 'b30_no_maa' and b.lead_id not in (select lead_id from maa)
$$;

do $$
declare d text := pg_get_functiondef('public.mgmt_report_people'::regproc);
        anchor text := '    union all
    select g.lead_id, g.d, g.amount, case when g.is_new';
begin
  if position(anchor in d) = 0 then raise exception 'anchor not found'; end if;
  d := replace(d, anchor, '    union all
    select pp.lead_id, null::date, null::numeric, pp.info
      from private.mgmt_push_people(p_tenant, p_b) pp
     where p_kind = ''push''
' || anchor);
  execute d;

  d := pg_get_functiondef('private.mgmt_list_args'::regproc);
  anchor := '(''mog_ss_stopped'', ''mss'', ''all'', ''stopped'', null)';
  if position(anchor in d) = 0 then raise exception 'anchor not found (args)'; end if;
  execute replace(d, anchor, anchor || ', (''b30_push'', ''push'', null, ''b30_push'', null), (''b30_no_maa'', ''push'', null, ''b30_no_maa'', null)');

  d := pg_get_functiondef('private.mgmt_list_catalog'::regproc);
  anchor := '(''mog_ss_stopped'', ''Magic of Gratitude'', ''Was in Sampann Sadhana before Magic of Gratitude, no SS batch since''),';
  if position(anchor in d) = 0 then raise exception 'anchor not found (catalog)'; end if;
  execute replace(d, anchor, anchor || '
    (''b30_push'', ''Sampann Sadhana'', ''Batch 29 or Academy (MAA) member, not registered in Batch 30''),
    (''b30_no_maa'', ''Sampann Sadhana'', ''Registered in Batch 30, no active Academy (MAA)''),');
end $$;
