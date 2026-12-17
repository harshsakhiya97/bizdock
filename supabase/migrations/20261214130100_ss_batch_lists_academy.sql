-- Sampann Sadhana (14 Dec 2026):
-- 1. The batch push lists work for any batch N: 'bN_push' (in Batch N-1, its Inner Circle, or an active Academy member, not registered
--    in Batch N) and 'bN_no_maa' (registered in Batch N, no active Academy). Workflow report lists for Batches 31 to 35 added.
-- 2. Every batch: active Academy (MAA) members who registered in it ('bN_maa_in') and who did not ('bN_maa_not').
-- 3. Academy: active members who have never registered in any Sampann Sadhana batch ('maa_never_ss').
-- "Registered" = bought the batch or on a 6-month / 1-year plan covering it (private.mgmt_batch_rows), as in the Batch 30 lists.
-- Only replaces / adds functions; no data changes.
create or replace function private.mgmt_push_people(p_tenant uuid, p_which text)
returns table(lead_id uuid, info text)
language sql stable security definer set search_path to '' as $$
  with w as (select (regexp_match(p_which, '^b(\d+)_(push|no_maa|maa_in|maa_not)$')) m),
  nb as (select (w.m[1])::int n, w.m[2] k from w where w.m is not null),
  br as (select r.batch, r.lead_id from private.mgmt_batch_rows(p_tenant, 'ss') r join nb on r.batch in (nb.n - 1, nb.n)),
  bprev as (select distinct x.lead_id from br x join nb on x.batch = nb.n - 1),
  bcur as (select distinct x.lead_id from br x join nb on x.batch = nb.n),
  icprev as (select si.lead_id from private.mgmt_ss_ic(p_tenant) si join nb on si.batch = nb.n - 1 and nb.k = 'push'),
  maa as (select m.lead_id, max(m.valid_till) till from private.mgmt_maa_members(p_tenant) m
           where m.valid_till >= current_date and (exists (select 1 from nb) or p_which = 'maa_never_ss') group by m.lead_id),
  anyss as (select distinct r.lead_id from private.mgmt_batch_rows(p_tenant, 'ss') r where p_which = 'maa_never_ss'),
  comm as (select pu.lead_id, min(pu.purchase_date) d
             from public.purchases pu join public.products pr on pr.id = pu.product_id
            where p_which in ('community', 'all_students') and pu.tenant_id = p_tenant and pr.name = 'Dr Amiett Kumar- Community'
              and pu.status = 'active' and pu.tm_revoked_at is null and pu.lead_id is not null
            group by pu.lead_id),
  cust as (select c.* from private.mgmt_customers(p_tenant) c where p_which = 'all_students')
  select p.lead_id,
         concat_ws(' + ', case when p.lead_id in (select lead_id from bprev) then 'Batch ' || (select n - 1 from nb) end,
                          case when p.lead_id in (select lead_id from icprev) then 'Inner Circle' end,
                          case when p.lead_id in (select lead_id from maa) then 'Academy' end) || ' · not in Batch ' || (select n from nb)
    from (select lead_id from bprev union select lead_id from icprev union select lead_id from maa) p
   where (select k from nb) = 'push' and p.lead_id not in (select lead_id from bcur)
  union all
  select b.lead_id, 'Batch ' || (select n from nb) || ' · no active Academy'
    from bcur b
   where (select k from nb) = 'no_maa' and b.lead_id not in (select lead_id from maa)
  union all
  select m.lead_id, 'Academy till ' || to_char(m.till, 'DD Mon YYYY') || ' · in Batch ' || (select n from nb)
    from maa m
   where (select k from nb) = 'maa_in' and m.lead_id in (select lead_id from bcur)
  union all
  select m.lead_id, 'Academy till ' || to_char(m.till, 'DD Mon YYYY') || ' · not in Batch ' || (select n from nb)
    from maa m
   where (select k from nb) = 'maa_not' and m.lead_id not in (select lead_id from bcur)
  union all
  select m.lead_id, 'Academy till ' || to_char(m.till, 'DD Mon YYYY') || ' · no Sampann Sadhana batch yet'
    from maa m
   where p_which = 'maa_never_ss' and m.lead_id not in (select lead_id from anyss)
  union all
  select cm.lead_id, 'Dr Amiett Kumar- Community since ' || to_char(cm.d, 'DD Mon YYYY')
    from comm cm where p_which = 'community'
  union all
  select c.lead_id, 'Student since ' || to_char(c.first_d, 'DD Mon YYYY') || ' · ' || c.n || ' purchase' || case when c.n = 1 then '' else 's' end
    from cust c
  union all
  select cm.lead_id, 'Community only (no course) since ' || to_char(cm.d, 'DD Mon YYYY')
    from comm cm where p_which = 'all_students' and cm.lead_id not in (select lead_id from cust)
$$;

-- the numbers for the boxes: each batch's active Academy members in / not in it, and active members with no batch at all
create or replace function public.mgmt_ss_academy(p_tenant uuid)
returns jsonb language plpgsql stable security definer set search_path = '' set statement_timeout = '60s' as $$
declare res jsonb;
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  with maa as (select distinct m.lead_id from private.mgmt_maa_members(p_tenant) m where m.valid_till >= current_date),
  br as (select distinct r.batch, r.lead_id from private.mgmt_batch_rows(p_tenant, 'ss') r)
  select jsonb_build_object(
    'maa', (select count(*) from maa),
    'never_ss', (select count(*) from maa where maa.lead_id not in (select br.lead_id from br)),
    'batches', coalesce((select jsonb_agg(jsonb_build_object('batch', b.batch,
        'took', (select count(*) from br x join maa on maa.lead_id = x.lead_id where x.batch = b.batch)) order by b.batch)
      from (select distinct br.batch from br) b), '[]'::jsonb))
    into res;
  return res;
end $$;
grant execute on function public.mgmt_ss_academy(uuid) to authenticated;

do $$
declare d text; anchor text;
begin
  -- any 'bN_…' / 'maa_never_ss' list key works as a workflow report list
  d := pg_get_functiondef('private.mgmt_list_args'::regproc);
  anchor := ') x(key, kind, a, b, f) where x.key = k;';
  if position(anchor in d) = 0 then raise exception 'anchor not found (args)'; end if;
  execute replace(d, anchor, anchor || '
  if kind is null and k ~ ''^(b\d+_(push|no_maa|maa_in|maa_not)|maa_never_ss)$'' then kind := ''push''; a := null; b := k; end if;');

  -- the list picker: Batches 31 to 35 (Batch 30 is already there)
  d := pg_get_functiondef('private.mgmt_list_catalog'::regproc);
  anchor := '(''b30_no_maa'', ''Sampann Sadhana'', ''Registered in Batch 30, no active Academy (MAA)''),';
  if position(anchor in d) = 0 then raise exception 'anchor not found (catalog)'; end if;
  execute replace(d, anchor, anchor || (select string_agg(format(E'\n    (''b%s_push'', ''Sampann Sadhana'', ''Batch %s or Academy (MAA) member, not registered in Batch %s''),\n    (''b%s_no_maa'', ''Sampann Sadhana'', ''Registered in Batch %s, no active Academy (MAA)''),', g, g - 1, g, g, g), '' order by g) from generate_series(31, 35) g)
    || E'\n    (''maa_never_ss'', ''MAA'', ''Active member who has never registered in a Sampann Sadhana batch''),');
end $$;
