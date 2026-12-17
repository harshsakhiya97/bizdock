-- Courses → Services: "Subscription based" tick. A ticked service belongs to a subscription plan (its tm_products) and has
-- a number of days; every purchase of it becomes a subscription of that plan, ending after those days (else the plan's months).
alter table public.products add column if not exists sub_days integer check (sub_days is null or sub_days > 0);

-- tick / untick a service (staff): p_plan null = not subscription based
create or replace function public.service_subscription_set(p_tenant uuid, p_product uuid, p_plan uuid, p_days integer)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_staff(p_tenant) then raise exception 'Only support / admin can change this.'; end if;
  if not exists (select 1 from public.products where id = p_product and tenant_id = p_tenant) then raise exception 'Service not found.'; end if;
  if p_plan is not null and not exists (select 1 from public.subscription_plans where id = p_plan and tenant_id = p_tenant) then raise exception 'Plan not found.'; end if;
  update public.subscription_plans set tm_products = array_remove(tm_products, p_product), updated_at = now()
   where tenant_id = p_tenant and p_product = any (tm_products) and id is distinct from p_plan;
  if p_plan is not null then
    update public.subscription_plans set tm_products = array_append(coalesce(tm_products, '{}'), p_product), updated_at = now()
     where id = p_plan and not (p_product = any (coalesce(tm_products, '{}')));
  end if;
  update public.products set sub_days = case when p_plan is null then null else p_days end where id = p_product;
end $$;
revoke all on function public.service_subscription_set(uuid, uuid, uuid, integer) from public, anon;
grant execute on function public.service_subscription_set(uuid, uuid, uuid, integer) to authenticated;

-- a purchase of a ticked service: the subscription ends after the service's days (else the plan's months)
create or replace function private.subscription_from_purchase()
returns trigger language plpgsql security definer set search_path = '' as $$
declare pl record; v_name text; v_days int;
begin
  if new.status <> 'active' or new.product_id is null or new.lead_id is null then return null; end if;
  select * into pl from public.subscription_plans where tenant_id = new.tenant_id and is_active and new.product_id = any (tm_products) limit 1;
  if pl.id is null then return null; end if;
  select name, sub_days into v_name, v_days from public.products where id = new.product_id;
  insert into public.subscriptions (tenant_id, lead_id, plan_id, start_date, end_date, start_batch, amount, source, purchase_id, note)
  values (new.tenant_id, new.lead_id, pl.id, new.purchase_date,
          case when v_days is not null then new.purchase_date + v_days - 1 else (new.purchase_date + make_interval(months => pl.months))::date - 1 end,
          (regexp_match(coalesce(v_name, ''), 'Batches\s+(\d+)', 'i'))[1]::int, new.total_amount, 'tagmango', new.id, 'From ' || coalesce(v_name, 'a TagMango purchase'))
  on conflict (purchase_id) do nothing;
  return null;
end $$;

-- Dr. Amiett Kumar's workspace (applied once on 9 Dec): editions and Inner Circle ticked; 6 Month = 180 days, 1 Year / Inner Circle = 365 days
-- (TagMango has no validity set on them); students of the two new editions (Batches 30 to 35 / 30 to 41) got their subscriptions.
-- update subscription_plans ... tm_products += the editions / Inner Circle; update products set sub_days = 180 | 365;
-- insert into subscriptions (...) select ... from purchases of 'Batches 30 to 35' / 'Batches 30 to 41' without one.
