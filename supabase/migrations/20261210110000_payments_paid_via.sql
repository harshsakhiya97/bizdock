-- Invoices & Payments: how each purchase was paid (TagMango, Razorpay, Manual = bank / UPI) and a filter for it.
-- Same function as before with p_vias added at the end (old calls keep working); the old signature is replaced.

create or replace function private.pay_via(p_source text, p_ref text)
returns text language sql immutable set search_path to '' as $$
  select coalesce(p_source, case when p_ref like 'tagmango%' then 'tagmango' end)
$$;

drop function if exists public.tm_payments_page(uuid, text, date, date, uuid, text, integer, integer, text, uuid[], text[]);

create or replace function public.tm_payments_page(p_tenant uuid, p_q text default null::text, p_from date default null::date, p_to date default null::date,
  p_course uuid default null::uuid, p_status text default null::text, p_offset integer default 0, p_limit integer default 25, p_sort text default null::text,
  p_courses uuid[] default null::uuid[], p_statuses text[] default null::text[], p_vias text[] default null::text[])
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to ''
as $function$
declare
  v_q text := nullif(lower(trim(coalesce(p_q, ''))), '');
  v_digits text := nullif(regexp_replace(coalesce(p_q, ''), '\D', '', 'g'), '');
  v_lim int := least(greatest(coalesce(p_limit, 25), 1), 10000);
  res jsonb;
begin
  if not (private.is_platform_owner()
          or (private.is_member(p_tenant) and (coalesce(private.lead_scope(p_tenant), 'none') = 'all'
                                                or private.has_permission(p_tenant, 'invoices', 'view')))) then
    return jsonb_build_object('total', 0, 'rows', '[]'::jsonb, 'stats', '{}'::jsonb, 'denied', true);
  end if;
  with f as (
    select p.id, p.name, p.price, p.gst_amount, p.total_amount, p.paid_amount, p.refund_amount, p.refunded_on,
           p.purchase_date, p.status, p.notes, p.external_ref, p.lead_id, p.product_id,
           private.pay_via(p.pay_source, p.external_ref) as paid_via,
           trim(coalesce(l.first_name, '') || ' ' || coalesce(l.last_name, '')) as buyer, l.phone, l.email, l.city
      from public.purchases p
      left join public.leads l on l.id = p.lead_id
     where p.tenant_id = p_tenant
       and (p_from is null or p.purchase_date >= p_from)
       and (p_to is null or p.purchase_date <= p_to)
       and (p_course is null or p.product_id = p_course)
       and (coalesce(cardinality(p_courses), 0) = 0 or p.product_id = any (p_courses))
       and (coalesce(cardinality(p_vias), 0) = 0 or coalesce(private.pay_via(p.pay_source, p.external_ref), 'other') = any (p_vias))
       and (coalesce(cardinality(p_statuses), 0) = 0
            or ('paid' = any (p_statuses) and coalesce(p.refund_amount, 0) = 0)
            or ('refunded' = any (p_statuses) and coalesce(p.refund_amount, 0) > 0))
       and (p_status is null
            or (p_status = 'paid' and coalesce(p.refund_amount, 0) = 0)
            or (p_status = 'refunded' and coalesce(p.refund_amount, 0) > 0))
       and (v_q is null
            or lower(coalesce(l.first_name, '') || ' ' || coalesce(l.last_name, '')) like '%' || v_q || '%'
            or lower(coalesce(l.email, '')) like '%' || v_q || '%'
            or lower(p.name) like '%' || v_q || '%'
            or lower(coalesce(p.external_ref, '')) like '%' || v_q || '%'
            or (v_digits is not null and length(v_digits) >= 4 and regexp_replace(coalesce(l.phone, ''), '\D', '', 'g') like '%' || v_digits || '%'))
  )
  select jsonb_build_object(
    'total', (select count(*) from f),
    'stats', (select jsonb_build_object(
                'count', count(*),
                'gross', coalesce(sum(total_amount), 0),
                'gst', coalesce(sum(gst_amount), 0),
                'refunds', coalesce(sum(refund_amount), 0),
                'refunded', count(*) filter (where coalesce(refund_amount, 0) > 0),
                'buyers', count(distinct lead_id) filter (where coalesce(paid_amount, 0) > 0),
                'billed', coalesce(sum(total_amount), 0),
                'collected', coalesce(sum(paid_amount), 0),
                'due', coalesce(sum(greatest(total_amount - coalesce(paid_amount, 0), 0)) filter (where status <> 'cancelled'), 0),
                'unpaid', count(*) filter (where status <> 'cancelled' and coalesce(paid_amount, 0) < total_amount - 0.01)) from f),
    'rows', coalesce((select jsonb_agg(to_jsonb(x) - 'rn' order by x.rn) from (
                select f.*, row_number() over (order by case when p_sort = 'date_asc' then purchase_date end asc nulls last, case when p_sort = 'student_asc' then lower(buyer) end asc, case when p_sort = 'student_desc' then lower(buyer) end desc, case when p_sort = 'course_asc' then lower(name) end asc, case when p_sort = 'course_desc' then lower(name) end desc, case when p_sort = 'amount_asc' then total_amount end asc nulls last, case when p_sort = 'amount_desc' then total_amount end desc nulls last, case when p_sort = 'paid_asc' then paid_amount end asc nulls last, case when p_sort = 'paid_desc' then paid_amount end desc nulls last, purchase_date desc nulls last, id) rn from f order by case when p_sort = 'date_asc' then purchase_date end asc nulls last, case when p_sort = 'student_asc' then lower(buyer) end asc, case when p_sort = 'student_desc' then lower(buyer) end desc, case when p_sort = 'course_asc' then lower(name) end asc, case when p_sort = 'course_desc' then lower(name) end desc, case when p_sort = 'amount_asc' then total_amount end asc nulls last, case when p_sort = 'amount_desc' then total_amount end desc nulls last, case when p_sort = 'paid_asc' then paid_amount end asc nulls last, case when p_sort = 'paid_desc' then paid_amount end desc nulls last, purchase_date desc nulls last, id offset greatest(coalesce(p_offset, 0), 0) limit v_lim) x), '[]'::jsonb)
  ) into res;
  return res;
end $function$;

grant execute on function public.tm_payments_page(uuid, text, date, date, uuid, text, integer, integer, text, uuid[], text[], text[]) to authenticated;
