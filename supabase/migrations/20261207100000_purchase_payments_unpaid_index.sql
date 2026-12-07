-- Collections & EMI reads the unpaid course EMIs of one workspace (status <> 'paid'): without this it scanned every paid row and timed out.
create index if not exists purchase_payments_tenant_unpaid on public.purchase_payments (tenant_id, due_on) where status <> 'paid';
