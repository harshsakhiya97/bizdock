-- A lead whose TagMango payment failed (and hasn't bought that course) is a Hot lead: new ones from now on, and those already in.
create or replace function private.tm_note_checkout(p_tenant uuid, p_lead uuid, r jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare v_course uuid;
begin
  if p_lead is null or r->>'id' is null then return; end if;
  v_course := (select id from public.products where tenant_id = p_tenant and source = 'tagmango' and external_ref = r->'mango'->>'_id' limit 1);
  insert into public.course_checkouts (tenant_id, lead_id, product_id, status, amount, currency, attempted_at, external_ref)
  values (p_tenant, p_lead, v_course, coalesce(r->>'status', 'unknown'), (r->'payment'->>'chargedAmount')::numeric, r->'payment'->>'currency',
          coalesce((r->>'occurredAt')::timestamptz, now()), 'tagmango:' || (r->>'id'))
  on conflict (tenant_id, external_ref) do update set status = excluded.status;
  -- tried to pay: a Hot lead (only a new one; students and leads the team already sorted keep theirs)
  update public.leads set temperature = 'hot'
   where id = p_lead and coalesce(temperature, 'new') = 'new'
     and not exists (select 1 from public.purchases p where p.lead_id = p_lead and p.product_id = v_course and p.status = 'active');
end $$;

-- quietly: no AI summaries redone for this
select set_config('bizdock.quiet', '1', true);
update public.leads l set temperature = 'hot'
 where l.tenant_id = 'a9bcb05d-64c1-4037-8812-e659303ae35e' and coalesce(l.temperature, 'new') = 'new'
   and exists (select 1 from public.course_checkouts c where c.lead_id = l.id
                 and not exists (select 1 from public.purchases p where p.lead_id = c.lead_id and p.product_id = c.product_id and p.status = 'active'));
