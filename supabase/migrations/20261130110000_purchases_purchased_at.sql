-- The moment of a purchase (not just its day). Applied live 30 Nov 2026.
-- TagMango orders: the time is in the order id (a MongoDB ObjectId starts with its creation time).
-- A purchase added in the CRM on its purchase day: the time it was added.
alter table public.purchases add column if not exists purchased_at timestamptz;

create or replace function private.tm_objectid_time(p_ref text) returns timestamptz
language sql immutable set search_path = '' as $$
  select case when p_ref ~ '^tagmango:[0-9a-f]{24}$'
              then to_timestamp(('x' || substr(p_ref, 10, 8))::bit(32)::bigint) end
$$;

create or replace function private.purchase_set_time() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.purchased_at is null then
    new.purchased_at := coalesce(private.tm_objectid_time(new.external_ref),
      case when new.purchase_date = (now() at time zone 'Asia/Kolkata')::date then now() end);
  end if;
  return new;
end $$;
drop trigger if exists purchases_set_time on public.purchases;
create trigger purchases_set_time before insert or update of external_ref, purchase_date on public.purchases
  for each row execute function private.purchase_set_time();

-- backfill
update public.purchases set purchased_at = private.tm_objectid_time(external_ref)
 where purchased_at is null and external_ref ~ '^tagmango:[0-9a-f]{24}$';
update public.purchases set purchased_at = created_at
 where purchased_at is null and (created_at at time zone 'Asia/Kolkata')::date = purchase_date;
-- orders paid on a later day than they were opened: keep their day only
update public.purchases set purchased_at = null
 where external_ref like 'tagmango:%' and (purchased_at at time zone 'Asia/Kolkata')::date <> purchase_date;

-- lead totals: the moment of the first / last purchase
alter table public.lead_totals add column if not exists first_at timestamptz, add column if not exists last_at timestamptz;

create or replace function private.lead_totals_refresh(p_lead uuid)
 returns void language sql security definer set search_path to '' as $function$
  with x as (
    select l.id, l.tenant_id,
           exists (select 1 from public.tenants t where t.id = l.tenant_id and 'courses-from-tagmango' = any (coalesce(t.extra_pages, '{}'))) any_buy
      from public.leads l where l.id = p_lead
  )
  insert into public.lead_totals (lead_id, tenant_id, purchases, billed, paid, first_date, last_date, last_course, first_at, last_at, updated_at)
  select x.id, x.tenant_id,
         count(p.id) filter (where p.status = 'active'),
         coalesce(sum(p.total_amount) filter (where p.status = 'active'), 0),
         coalesce(sum(p.paid_amount) filter (where p.status = 'active'), 0),
         min(p.purchase_date) filter (where p.status = 'active' and (p.paid_amount > 0 or x.any_buy)),
         max(p.purchase_date) filter (where p.status = 'active'),
         (array_agg(p.name order by p.purchase_date desc, p.purchased_at desc nulls last, p.created_at desc) filter (where p.status = 'active'))[1],
         (array_agg(p.purchased_at order by p.purchase_date, p.purchased_at nulls last) filter (where p.status = 'active' and (p.paid_amount > 0 or x.any_buy)))[1],
         (array_agg(p.purchased_at order by p.purchase_date desc, p.purchased_at desc nulls last) filter (where p.status = 'active'))[1],
         now()
    from x left join public.purchases p on p.lead_id = x.id
   group by x.id, x.tenant_id, x.any_buy
  on conflict (lead_id) do update set purchases = excluded.purchases, billed = excluded.billed, paid = excluded.paid,
    first_date = excluded.first_date, last_date = excluded.last_date, last_course = excluded.last_course,
    first_at = excluded.first_at, last_at = excluded.last_at, updated_at = now();
$function$;

with a as (
  select p.lead_id,
         (array_agg(p.purchased_at order by p.purchase_date, p.purchased_at nulls last) filter (where p.status='active' and (p.paid_amount > 0 or 'courses-from-tagmango' = any (coalesce(t.extra_pages,'{}')))))[1] fa,
         (array_agg(p.purchased_at order by p.purchase_date desc, p.purchased_at desc nulls last) filter (where p.status='active'))[1] la
    from public.purchases p join public.tenants t on t.id = p.tenant_id
   where p.lead_id is not null group by p.lead_id)
update public.lead_totals x set first_at = a.fa, last_at = a.la from a
 where a.lead_id = x.lead_id and (x.first_at is distinct from a.fa or x.last_at is distinct from a.la);

-- leads_page rows carry the times
do $m$
declare d text;
begin
  select pg_get_functiondef(p.oid) into d from pg_proc p join pg_namespace s on s.oid=p.pronamespace where s.nspname='public' and p.proname='leads_page';
  if position('first_at' in d) = 0 then
    d := replace(d, $a$select l.*, t.purchases, t.billed, t.paid, t.first_date, t.last_date, t.last_course$a$,
                    $a$select l.*, t.purchases, t.billed, t.paid, t.first_date, t.last_date, t.last_course, t.first_at, t.last_at$a$);
    d := replace(d, $a$'first_date', p.first_date, 'last_date', p.last_date, 'last_course', p.last_course$a$,
                    $a$'first_date', p.first_date, 'last_date', p.last_date, 'last_course', p.last_course, 'first_at', p.first_at, 'last_at', p.last_at$a$);
    if position('''first_at'', p.first_at' in d) = 0 then raise exception 'rows clause not found'; end if;
    execute d;
  end if;
end $m$;
