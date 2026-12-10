-- Amiett dashboard: revenue by where it was paid — TagMango, the sheets (Manual Access = bank / UPI, Inner Circle sheet), Razorpay.
-- Revenue now also counts (other workspaces have none of these, so nothing changes for them):
--   bank / UPI payments on purchases added here (purchases.pay_source = 'manual', no TagMango order)
--   Inner Circle sheet / added-here subscription payments, unless the same money is already a purchase payment
--   (same student, a course of the plan, same amount ±₹1, within 5 days)

/** subscription payments that are money of their own (not the same payment as on a purchase) */
create or replace function private.sub_own_payments(p_tenant uuid, p_from date, p_to date)
returns table (lead_id uuid, business_id uuid, paid_on date, amount numeric)
language sql stable security definer set search_path to '' as $$
  select s.lead_id, l.business_id, sp.paid_on, sp.amount
    from public.subscription_payments sp
    join public.subscriptions s on s.id = sp.subscription_id
    join public.subscription_plans pl on pl.id = s.plan_id
    left join public.leads l on l.id = s.lead_id
   where sp.tenant_id = p_tenant and sp.paid_on between p_from and p_to and s.source <> 'tagmango'
     and not exists (
       select 1 from public.purchase_payments pp join public.purchases pu on pu.id = pp.purchase_id
        where pu.lead_id = s.lead_id and pu.product_id = any (pl.tm_products) and pp.status = 'paid'
          and abs(pp.amount - sp.amount) <= 1 and pp.paid_on between sp.paid_on - 5 and sp.paid_on + 5)
$$;

-- owner_dashboard: those two in its revenue too
select private.tm_patch('public.owner_dashboard(uuid,date,date,uuid)'::regprocedure,
  $o$       and pu.external_ref like 'tagmango:%' and pu.tm_revoked_at is null
  ),$o$,
  $n$       and (pu.external_ref like 'tagmango:%' or pu.pay_source = 'manual') and pu.tm_revoked_at is null
    union all
    select coalesce(so.business_id, b.zero), so.paid_on, so.amount::numeric
      from b, private.sub_own_payments(p_tenant, b.pf, b.t) so
  ),$n$);

/** the dashboard's revenue split by where it was paid (same rules as owner_dashboard) */
create or replace function public.revenue_by_source(p_tenant uuid, p_from date, p_to date, p_business uuid default null)
returns jsonb language sql stable security definer set search_path to '' as $$
  with b as (
    select p_from f, p_to t, (p_from::timestamp at time zone 'Asia/Kolkata') d0, ((p_to + 1)::timestamp at time zone 'Asia/Kolkata') d1
     where private.is_owner_view(p_tenant)
  ),
  pp as (
    select pp.label, pu.pay_source, (pp.amount - coalesce(pu.refund_amount, 0))::numeric amt
      from public.purchase_payments pp join public.purchases pu on pu.id = pp.purchase_id, b
     where pp.tenant_id = p_tenant and pp.status = 'paid' and pp.paid_on between b.f and b.t
       and (pu.external_ref like 'tagmango:%' or pu.pay_source = 'manual') and pu.tm_revoked_at is null
       and (p_business is null or pu.business_id = p_business)
  ),
  so as (
    select so.amount from b, private.sub_own_payments(p_tenant, b.f, b.t) so where p_business is null or so.business_id = p_business
  ),
  rz as (
    select (r.amount - coalesce(r.amount_refunded, 0))::numeric amt
      from public.razorpay_payments r left join public.leads l on l.id = r.lead_id, b
     where r.tenant_id = p_tenant and r.captured and r.invoice_id is null and r.paid_at >= b.d0 and r.paid_at < b.d1
       and (p_business is null or l.business_id = p_business)
  ),
  inv as (
    select ip.amount::numeric amt from public.invoice_payments ip join public.invoices i on i.id = ip.invoice_id, b
     where ip.tenant_id = p_tenant and ip.status = 'paid' and ip.paid_on between b.f and b.t and (p_business is null or i.business_id = p_business)
  ),
  x as (
    select coalesce((select sum(amt) from pp where label not ilike 'manual%'), 0) tagmango,
           coalesce((select sum(amt) from pp where label ilike 'manual%'), 0) manual_sheet,
           coalesce((select sum(amount) from so), 0) ic_sheet,
           coalesce((select sum(amt) from rz), 0) razorpay,
           coalesce((select sum(amt) from inv), 0) invoices
  )
  select jsonb_build_object('tagmango', tagmango, 'manual_sheet', manual_sheet, 'ic_sheet', ic_sheet, 'sheets', manual_sheet + ic_sheet,
                            'razorpay', razorpay, 'invoices', invoices, 'total', tagmango + manual_sheet + ic_sheet + razorpay + invoices)
    from x, b
$$;
grant execute on function public.revenue_by_source(uuid, date, date, uuid) to authenticated;
