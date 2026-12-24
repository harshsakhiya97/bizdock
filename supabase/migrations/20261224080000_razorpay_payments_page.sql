-- Payments → History logs, Funnel → Payments, the Funnel Ads report: the payments a page at a time, access checked once
-- (the table's row checks, one of them a lead lookup per row, timed out on a workspace with ~16,000 payments and ~1 lakh
-- leads). Payments → view, or Funnels → view (the funnel pages), as the table's own policies allow.
create or replace function public.razorpay_payments_page(p_tenant uuid, p_from timestamptz default null, p_to timestamptz default null, p_offset int default 0, p_limit int default 1000)
returns table (id uuid, payment_id text, order_id text, amount numeric, status text, method text, email text, phone text, description text, notes jsonb,
               amount_refunded numeric, error_description text, vpa text, bank text, wallet text, paid_at timestamptz, capture_error text,
               lead_id uuid, integration_id uuid, leads jsonb)
language plpgsql stable security definer set search_path to ''
as $$
begin
  if not (private.has_permission(p_tenant, 'payments', 'view') or private.has_permission(p_tenant, 'funnels', 'view') or private.is_platform_owner()) then
    raise exception 'You can’t see payments.';
  end if;
  return query
    select p.id, p.payment_id, p.order_id, p.amount, p.status, p.method, p.email, p.phone, p.description, p.notes,
           p.amount_refunded, p.error_description, p.vpa, p.bank, p.wallet, p.paid_at, p.capture_error, p.lead_id, p.integration_id,
           case when l.id is null then null else jsonb_build_object('first_name', l.first_name, 'last_name', l.last_name) end
      from public.razorpay_payments p
      left join public.leads l on l.id = p.lead_id
     where p.tenant_id = p_tenant
       and (p_from is null or p.paid_at >= p_from)
       and (p_to is null or p.paid_at <= p_to)
     order by p.paid_at desc nulls last, p.id
     offset greatest(coalesce(p_offset, 0), 0) limit least(greatest(coalesce(p_limit, 1000), 1), 1000);
end $$;
grant execute on function public.razorpay_payments_page(uuid, timestamptz, timestamptz, int, int) to authenticated;
