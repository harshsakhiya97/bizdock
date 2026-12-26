-- Invoice edit panel → Client name / Phone: the invoice's client (shown in the invoice list and printed), its bookings /
-- orders on it and the client record follow. Needs bookings edit. Only updates; nothing deleted.
create or replace function public.invoice_set_client(p_invoice uuid, p_name text, p_phone text) returns void
language plpgsql security definer set search_path = '' as $$
declare inv public.invoices; v_name text := btrim(coalesce(p_name, '')); v_phone text := nullif(btrim(coalesce(p_phone, '')), '');
begin
  select * into inv from public.invoices where id = p_invoice;
  if inv.id is null then raise exception 'Invoice not found.'; end if;
  if not private.has_permission(inv.tenant_id, 'bookings', 'edit') then raise exception 'You can’t edit invoices.'; end if;
  if v_name = '' then raise exception 'Enter the client name.'; end if;
  if v_name is not distinct from inv.client_name and v_phone is not distinct from inv.phone then return; end if;
  update public.invoices
     set client_name = v_name, phone = v_phone,
         buyer = coalesce(buyer, '{}'::jsonb) || jsonb_build_object('name', v_name, 'phone', coalesce(v_phone, ''))
   where id = inv.id;
  update public.bookings set client_name = v_name, phone = coalesce(v_phone, phone) where invoice_id = inv.id;
  if inv.customer_id is not null then
    update public.customers set full_name = v_name, phone = coalesce(v_phone, phone) where id = inv.customer_id;
  end if;
end $$;
revoke all on function public.invoice_set_client(uuid, text, text) from public, anon;
grant execute on function public.invoice_set_client(uuid, text, text) to authenticated;
