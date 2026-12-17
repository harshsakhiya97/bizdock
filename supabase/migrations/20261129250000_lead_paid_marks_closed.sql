-- Course workspaces (extra_pages 'courses-from-tagmango'): once a lead has paid anything, it is a Student,
-- so its category becomes Closed (as the TagMango import does for buyers).
create or replace function private.lead_paid_closed() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(new.paid, 0) > 0 and (tg_op = 'INSERT' or coalesce(old.paid, 0) <= 0) then
    update public.leads l set temperature = 'closed'
      from public.tenants t
     where l.id = new.lead_id and t.id = l.tenant_id
       and 'courses-from-tagmango' = any (coalesce(t.extra_pages, '{}'))
       and l.temperature is distinct from 'closed';
  end if;
  return null;
end $$;
drop trigger if exists lead_totals_paid_closed on public.lead_totals;
create trigger lead_totals_paid_closed after insert or update of paid on public.lead_totals
  for each row execute function private.lead_paid_closed();
-- leads that already paid but are not Closed yet
update public.leads l set temperature = 'closed'
  from public.lead_totals x, public.tenants t
 where x.lead_id = l.id and x.paid > 0 and t.id = l.tenant_id
   and 'courses-from-tagmango' = any (coalesce(t.extra_pages, '{}'))
   and l.temperature is distinct from 'closed';
