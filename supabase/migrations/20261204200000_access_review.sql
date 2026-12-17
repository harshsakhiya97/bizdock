-- Access review (Amiett; Owner, Admin / HR and support only): TagMango manual accesses come in as ₹0 purchases
-- ("Given on TagMango"). The team marks each one: part of a subscription, given free (complimentary), or a real course purchase.
alter table public.purchases add column if not exists access_kind text check (access_kind in ('subscription', 'free', 'course'));
alter table public.purchases add column if not exists subscription_id uuid references public.subscriptions(id) on delete set null;
create index if not exists purchases_manual_access on public.purchases (tenant_id) where notes like 'Given on TagMango%';

-- Owner, Admin / HR or our support team
create or replace function private.is_staff(p_tenant uuid) returns boolean language sql stable security definer set search_path = '' as $$
  select private.is_platform_owner() or exists (
    select 1 from public.tenant_members m left join public.roles r on r.id = m.role_id
     where m.tenant_id = p_tenant and m.user_id = (select auth.uid()) and m.status = 'active'
       and (m.is_support or coalesce(r.level, 99) <= 1 or coalesce(r.is_admin, false)))
$$;

-- every manual access, with what it is now and the subscription it most likely belongs to
create or replace function public.access_review_list(p_tenant uuid)
returns table (id uuid, lead_id uuid, student text, phone text, email text, product_id uuid, course text, given_on date, note text,
               access_kind text, subscription_id uuid, plan text, suggest_id uuid, suggest text, subs jsonb)
language sql stable security definer set search_path = '' as $$
  select pu.id, pu.lead_id, concat_ws(' ', l.first_name, l.last_name), l.phone, l.email, pu.product_id, p.name, pu.purchase_date, pu.notes,
         pu.access_kind, pu.subscription_id, lp.name,
         sg.id, sg.label,
         coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'label', pl.name || ' · ' || to_char(s.start_date, 'DD Mon YYYY') || ' – ' || to_char(s.end_date, 'DD Mon YYYY')) order by s.start_date desc)
                     from public.subscriptions s join public.subscription_plans pl on pl.id = s.plan_id where s.lead_id = pu.lead_id), '[]'::jsonb)
    from public.purchases pu join public.leads l on l.id = pu.lead_id join public.products p on p.id = pu.product_id
    left join public.subscriptions ls on ls.id = pu.subscription_id left join public.subscription_plans lp on lp.id = ls.plan_id
    left join lateral (
      select s.id, pl.name || ' · ' || to_char(s.start_date, 'DD Mon YYYY') || ' – ' || to_char(s.end_date, 'DD Mon YYYY') label
        from public.subscriptions s join public.subscription_plans pl on pl.id = s.plan_id
       where s.lead_id = pu.lead_id and s.cancelled_at is null
       order by (pu.purchase_date between s.start_date - 30 and s.end_date) desc, (pu.product_id = any (pl.fixed_courses)) desc, s.start_date desc
       limit 1) sg on true
   where pu.tenant_id = p_tenant and pu.status = 'active' and pu.notes like 'Given on TagMango%' and private.is_staff(p_tenant)
   order by pu.purchase_date desc
$$;

-- mark accesses: 'subscription' (with the subscription), 'free', 'course', or null (not reviewed)
create or replace function public.access_review_set(p_tenant uuid, p_ids uuid[], p_kind text, p_sub uuid default null)
returns int language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  if not private.is_staff(p_tenant) then raise exception 'Only the Owner, Admin / HR or support can do this.'; end if;
  if p_kind = 'subscription' and p_sub is null then raise exception 'Pick the subscription.'; end if;
  update public.purchases pu set access_kind = p_kind, subscription_id = case when p_kind = 'subscription' then p_sub end
   where pu.tenant_id = p_tenant and pu.id = any (p_ids) and pu.notes like 'Given on TagMango%'
     and (p_kind is distinct from 'subscription' or exists (select 1 from public.subscriptions s where s.id = p_sub and s.lead_id = pu.lead_id));
  get diagnostics n = row_count;
  -- the subscription lists these courses as given
  delete from public.subscription_grants g using public.purchases pu
   where pu.id = any (p_ids) and g.purchase_id = pu.id and g.subscription_id is distinct from pu.subscription_id;
  if p_kind = 'subscription' then
    insert into public.subscription_grants (subscription_id, product_id, tenant_id, purchase_id)
    select p_sub, pu.product_id, pu.tenant_id, pu.id from public.purchases pu where pu.id = any (p_ids) and pu.subscription_id = p_sub
    on conflict (subscription_id, product_id) do update set purchase_id = excluded.purchase_id;
  end if;
  return n;
end $$;

-- a subscription for a student straight from here (a record: nothing is ordered on TagMango), with these accesses in it
create or replace function public.access_review_new_sub(p_tenant uuid, p_lead uuid, p_plan uuid, p_start date, p_end date, p_amount numeric, p_note text, p_ids uuid[])
returns uuid language plpgsql security definer set search_path = '' as $$
declare v uuid;
begin
  if not private.is_staff(p_tenant) then raise exception 'Only the Owner, Admin / HR or support can do this.'; end if;
  insert into public.subscriptions (tenant_id, lead_id, plan_id, start_date, end_date, amount, source, note, created_by)
  values (p_tenant, p_lead, p_plan, p_start, p_end, coalesce(p_amount, 0), 'import', nullif(trim(p_note), ''), private.my_member_id(p_tenant))
  returning id into v;
  if coalesce(array_length(p_ids, 1), 0) > 0 then perform public.access_review_set(p_tenant, p_ids, 'subscription', v); end if;
  return v;
end $$;

revoke all on function public.access_review_list(uuid) from public, anon;
revoke all on function public.access_review_set(uuid, uuid[], text, uuid) from public, anon;
revoke all on function public.access_review_new_sub(uuid, uuid, uuid, date, date, numeric, text, uuid[]) from public, anon;
grant execute on function public.access_review_list(uuid), public.access_review_set(uuid, uuid[], text, uuid),
  public.access_review_new_sub(uuid, uuid, uuid, date, date, numeric, text, uuid[]) to authenticated;
revoke all on function private.is_staff(uuid) from public, anon;

update public.tenants set extra_pages = extra_pages || array['/access-review']
 where id = 'a9bcb05d-64c1-4037-8812-e659303ae35e' and not ('/access-review' = any (coalesce(extra_pages, '{}')));
