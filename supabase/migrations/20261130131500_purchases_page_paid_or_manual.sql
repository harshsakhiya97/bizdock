-- Billing → Purchases: two kinds. 'paid' = bought at TagMango's checkout; 'manual' = attached by hand — given on the
-- TagMango dashboard, or attached in the CRM (which also orders it on TagMango; it stays 'manual' after the sync links it).
-- Applied live 30 Nov 2026 (replaces purchases_page from 20261130130000).
create or replace function private.purchase_kind(p_ref text, p_created_by uuid, p_pushed timestamptz) returns text
language sql immutable set search_path = '' as $$
  select case when p_ref like 'tagmango-manual:%' or p_created_by is not null or p_pushed is not null or p_ref is null then 'manual' else 'paid' end
$$;

create or replace function public.purchases_page(p_tenant uuid, p_q text default null, p_source text default null, p_course uuid default null,
  p_from date default null, p_to date default null, p_offset int default 0, p_limit int default 20)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_q text := nullif(lower(trim(coalesce(p_q, ''))), '');
  v_digits text := nullif(regexp_replace(coalesce(p_q, ''), '\D', '', 'g'), '');
  v_lim int := least(greatest(coalesce(p_limit, 20), 1), 200);
  res jsonb;
begin
  if not (private.is_platform_owner()
          or (private.is_member(p_tenant) and (coalesce(private.lead_scope(p_tenant), 'none') = 'all'
                                                or private.has_permission(p_tenant, 'invoices', 'view')))) then
    return jsonb_build_object('total', 0, 'rows', '[]'::jsonb, 'stats', '{}'::jsonb, 'denied', true);
  end if;
  with f as (
    select p.id, p.lead_id, p.name, p.product_id, p.purchase_date, p.purchased_at, p.total_amount, p.paid_amount, p.refund_amount,
           p.status, p.notes, p.external_ref, p.tm_status,
           private.purchase_kind(p.external_ref, p.created_by, p.tm_pushed_at) as source,
           (p.external_ref like 'tagmango-manual:%') as given_on_tagmango,
           trim(coalesce(l.first_name, '') || ' ' || coalesce(l.last_name, '')) as buyer, l.phone, l.email
      from public.purchases p
      left join public.leads l on l.id = p.lead_id
     where p.tenant_id = p_tenant
       and (p_from is null or p.purchase_date >= p_from)
       and (p_to is null or p.purchase_date <= p_to)
       and (p_course is null or p.product_id = p_course)
       and (p_source is null or p_source = private.purchase_kind(p.external_ref, p.created_by, p.tm_pushed_at))
       and (v_q is null
            or lower(coalesce(l.first_name, '') || ' ' || coalesce(l.last_name, '')) like '%' || v_q || '%'
            or lower(coalesce(l.email, '')) like '%' || v_q || '%'
            or lower(p.name) like '%' || v_q || '%'
            or lower(coalesce(l.extra->>'tagmango_id', '')) = v_q
            or (v_digits is not null and length(v_digits) >= 4 and regexp_replace(coalesce(l.phone, ''), '\D', '', 'g') like '%' || v_digits || '%'))
  )
  select jsonb_build_object(
    'total', (select count(*) from f),
    'stats', (select jsonb_build_object(
                'count', count(*),
                'billed', coalesce(sum(total_amount) filter (where status <> 'cancelled'), 0),
                'paid', coalesce(sum(paid_amount) filter (where status <> 'cancelled'), 0),
                'paid_count', count(*) filter (where source = 'paid'),
                'manual', count(*) filter (where source = 'manual'),
                'students', count(distinct lead_id)) from f),
    'rows', coalesce((select jsonb_agg(to_jsonb(x) order by x.purchase_date desc, x.purchased_at desc nulls last, x.id) from (
                select * from f order by purchase_date desc, purchased_at desc nulls last, id
                offset greatest(coalesce(p_offset, 0), 0) limit v_lim) x), '[]'::jsonb)
  ) into res;
  return res;
end $$;
