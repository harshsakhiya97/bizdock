-- Course workspaces (extra_pages 'courses-from-tagmango'): any active purchase makes a Student, even a ₹0 one.
-- Other workspaces unchanged (a Student / customer = paid something). Applied live 30 Nov 2026.

create or replace function private.lead_totals_refresh(p_lead uuid)
 returns void language sql security definer set search_path to '' as $function$
  insert into public.lead_totals (lead_id, tenant_id, purchases, billed, paid, first_date, last_date, last_course, updated_at)
  select l.id, l.tenant_id,
         count(p.id) filter (where p.status = 'active'),
         coalesce(sum(p.total_amount) filter (where p.status = 'active'), 0),
         coalesce(sum(p.paid_amount) filter (where p.status = 'active'), 0),
         min(p.purchase_date) filter (where p.status = 'active' and (p.paid_amount > 0
              or exists (select 1 from public.tenants t where t.id = l.tenant_id and 'courses-from-tagmango' = any (coalesce(t.extra_pages, '{}'))))),
         max(p.purchase_date) filter (where p.status = 'active'),
         (array_agg(p.name order by p.purchase_date desc, p.created_at desc) filter (where p.status = 'active'))[1],
         now()
    from public.leads l left join public.purchases p on p.lead_id = l.id
   where l.id = p_lead
   group by l.id, l.tenant_id
  on conflict (lead_id) do update set purchases = excluded.purchases, billed = excluded.billed, paid = excluded.paid,
    first_date = excluded.first_date, last_date = excluded.last_date, last_course = excluded.last_course, updated_at = now();
$function$;

create or replace function private.lead_paid_closed() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (coalesce(new.paid, 0) > 0 or coalesce(new.purchases, 0) > 0)
     and (tg_op = 'INSERT' or (coalesce(old.paid, 0) <= 0 and coalesce(old.purchases, 0) <= 0)) then
    update public.leads l set temperature = 'closed'
      from public.tenants t
     where l.id = new.lead_id and t.id = l.tenant_id
       and 'courses-from-tagmango' = any (coalesce(t.extra_pages, '{}'))
       and l.temperature is distinct from 'closed';
  end if;
  return null;
end $$;
drop trigger if exists lead_totals_paid_closed on public.lead_totals;
create trigger lead_totals_paid_closed after insert or update of paid, purchases on public.lead_totals
  for each row execute function private.lead_paid_closed();

do $m$
declare d text;
begin
  select pg_get_functiondef(p.oid) into d from pg_proc p join pg_namespace s on s.oid=p.pronamespace where s.nspname='public' and p.proname='leads_page';
  if position('v_any_buy' in d) = 0 then
    d := replace(d, $a$  v_lim int := least(greatest(coalesce(p_limit, 25), 1), 200);$a$,
      $a$  v_lim int := least(greatest(coalesce(p_limit, 25), 1), 200);
  -- course workspaces: any purchase (even ₹0) makes a Student; elsewhere a paid one
  v_any_buy boolean := exists (select 1 from public.tenants t where t.id = p_tenant and 'courses-from-tagmango' = any (coalesce(t.extra_pages, '{}')));$a$);
    d := replace(d, $a$and case when p_mode = 'students' then coalesce(t.paid, 0) > 0 else coalesce(t.paid, 0) <= 0 end$a$,
      $a$and case when p_mode = 'students' then (coalesce(t.paid, 0) > 0 or (v_any_buy and coalesce(t.purchases, 0) > 0))
                else not (coalesce(t.paid, 0) > 0 or (v_any_buy and coalesce(t.purchases, 0) > 0)) end$a$);
    if position('v_any_buy and coalesce(t.purchases' in d) = 0 then raise exception 'mode clause not found'; end if;
    execute d;
  end if;
end $m$;

-- existing ₹0 buyers in course workspaces
select private.lead_totals_refresh(x.lead_id)
  from public.lead_totals x join public.leads l on l.id = x.lead_id join public.tenants t on t.id = l.tenant_id
 where 'courses-from-tagmango' = any (coalesce(t.extra_pages, '{}')) and x.purchases > 0 and x.paid <= 0;
update public.leads l set temperature = 'closed' from public.lead_totals x, public.tenants t
 where x.lead_id = l.id and t.id = l.tenant_id and 'courses-from-tagmango' = any (coalesce(t.extra_pages, '{}'))
   and x.purchases > 0 and l.temperature is distinct from 'closed';
