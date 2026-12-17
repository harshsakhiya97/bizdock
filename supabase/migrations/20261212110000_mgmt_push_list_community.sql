-- Workflow report list: everyone who has "Dr Amiett Kumar- Community" (TagMango gives it free with purchases), kind 'push', b = 'community'
create or replace function private.mgmt_push_people(p_tenant uuid, p_which text)
returns table(lead_id uuid, info text)
language sql stable security definer set search_path to '' as $$
  with br as (select r.batch, r.lead_id from private.mgmt_batch_rows(p_tenant, 'ss') r where r.batch in (29, 30) and p_which in ('b30_push', 'b30_no_maa')),
  b29 as (select distinct x.lead_id from br x where x.batch = 29),
  b30 as (select distinct x.lead_id from br x where x.batch = 30),
  ic29 as (select si.lead_id from private.mgmt_ss_ic(p_tenant) si where si.batch = 29 and p_which = 'b30_push'),
  maa as (select distinct m.lead_id from private.mgmt_maa_members(p_tenant) m where m.valid_till >= current_date and p_which in ('b30_push', 'b30_no_maa'))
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
  union all
  select pu.lead_id, 'Dr Amiett Kumar- Community since ' || to_char(min(pu.purchase_date), 'DD Mon YYYY')
    from public.purchases pu join public.products pr on pr.id = pu.product_id
   where p_which = 'community' and pu.tenant_id = p_tenant and pr.name = 'Dr Amiett Kumar- Community'
     and pu.status = 'active' and pu.tm_revoked_at is null and pu.lead_id is not null
   group by pu.lead_id
$$;

do $$
declare d text;
        anchor text;
begin
  d := pg_get_functiondef('private.mgmt_list_args'::regproc);
  anchor := '(''b30_no_maa'', ''push'', null, ''b30_no_maa'', null)';
  if position(anchor in d) = 0 then raise exception 'anchor not found (args)'; end if;
  execute replace(d, anchor, anchor || ', (''community'', ''push'', null, ''community'', null)');

  d := pg_get_functiondef('private.mgmt_list_catalog'::regproc);
  anchor := '(''b30_no_maa'', ''Sampann Sadhana'', ''Registered in Batch 30, no active Academy (MAA)''),';
  if position(anchor in d) = 0 then raise exception 'anchor not found (catalog)'; end if;
  execute replace(d, anchor, anchor || '
    (''community'', ''Community'', ''Dr Amiett Kumar- Community: everyone who has it''),');
end $$;
