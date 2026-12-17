-- Organisation chart: a role can sit under another role (e.g. new roles under IT Executive), even before anyone has it.
alter table public.roles add column if not exists parent_role_id uuid references public.roles(id) on delete set null;
create index if not exists roles_parent on public.roles (parent_role_id);

-- Owner dashboard revenue also counts course payments imported from TagMango (purchase_payments of purchases whose
-- external_ref starts 'tagmango:'), less their refunds. Other payment sources are unchanged.
create index if not exists purchase_payments_tenant_paid on public.purchase_payments (tenant_id, paid_on) where status = 'paid';
do $mig$
declare d text := pg_get_functiondef('public.owner_dashboard(uuid,date,date,uuid)'::regprocedure);
  old text := E'     where r.tenant_id = p_tenant and r.captured and r.invoice_id is null\n       and r.paid_at >= b.pd0 and r.paid_at < b.d1\n  ),';
  new text := E'     where r.tenant_id = p_tenant and r.captured and r.invoice_id is null\n       and r.paid_at >= b.pd0 and r.paid_at < b.d1\n    union all\n    select coalesce(pu.business_id, b.zero), pp.paid_on, (pp.amount - coalesce(pu.refund_amount, 0))::numeric\n      from public.purchase_payments pp join public.purchases pu on pu.id = pp.purchase_id, b\n     where pp.tenant_id = p_tenant and pp.status = ''paid'' and pp.paid_on between b.pf and b.t\n       and pu.external_ref like ''tagmango:%''\n  ),';
begin
  if position('purchase_payments' in d) > 0 then return; end if;
  if position(old in d) = 0 then raise exception 'owner_dashboard: revenue block not found'; end if;
  execute replace(d, old, new);
end $mig$;

-- Dashboard "needs attention" counts read only these lead columns: an index they can be answered from.
create index if not exists leads_tenant_cover on public.leads (tenant_id) include (stage_id, temperature, is_archived, business_id);
