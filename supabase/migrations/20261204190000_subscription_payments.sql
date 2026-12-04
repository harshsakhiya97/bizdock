-- Subscriptions paid in parts (Inner Circle): each payment against a subscription; pending = amount − paid.
-- Also an 'import' source (from the team's sheets: recorded only, nothing given or ordered on TagMango).
alter table public.subscriptions drop constraint if exists subscriptions_source_check;
alter table public.subscriptions add constraint subscriptions_source_check check (source in ('crm', 'tagmango', 'import'));

create table if not exists public.subscription_payments (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  subscription_id uuid not null references public.subscriptions(id) on delete cascade,
  amount numeric not null check (amount > 0),
  paid_on date,
  mode text,
  note text,
  created_by uuid references public.tenant_members(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists subscription_payments_sub on public.subscription_payments (subscription_id);
alter table public.subscription_payments enable row level security;
drop policy if exists "subscription_payments: members" on public.subscription_payments;
create policy "subscription_payments: members" on public.subscription_payments for all to authenticated using (private.is_member(tenant_id)) with check (private.is_member(tenant_id));
grant select, insert, update on public.subscription_payments to authenticated;

-- only subscriptions added in the CRM give courses (TagMango Editions and imported ones are records)
create or replace function private.subscription_grant(p_sub uuid) returns int
language plpgsql security definer set search_path = '' as $$
declare s record; c record; v_pur uuid; n int := 0;
begin
  select su.*, pl.name plan_name into s from public.subscriptions su join public.subscription_plans pl on pl.id = su.plan_id where su.id = p_sub;
  if s.id is null or s.cancelled_at is not null or s.end_date < (now() at time zone 'Asia/Kolkata')::date then return 0; end if;
  if s.source <> 'crm' then return 0; end if;
  for c in select p.id, p.name, p.business_id from public.products p where p.id in (select private.subscription_courses(p_sub))
                and not exists (select 1 from public.subscription_grants g where g.subscription_id = p_sub and g.product_id = p.id) loop
    select id into v_pur from public.purchases where lead_id = s.lead_id and product_id = c.id and status = 'active' limit 1;
    if v_pur is null then
      insert into public.purchases (tenant_id, business_id, lead_id, product_id, name, price, gst_amount, total_amount, purchase_date, status, notes)
      values (s.tenant_id, c.business_id, s.lead_id, c.id, left(c.name, 200), 0, 0, 0, greatest(s.start_date, (now() at time zone 'Asia/Kolkata')::date), 'active',
              'Included in subscription: ' || s.plan_name)
      returning id into v_pur;
      n := n + 1;
    end if;
    insert into public.subscription_grants (subscription_id, product_id, tenant_id, purchase_id) values (p_sub, c.id, s.tenant_id, v_pur)
    on conflict do nothing;
  end loop;
  return n;
end $$;

-- the list, with paid and pending
drop function if exists public.subscriptions_list(uuid);
create or replace function public.subscriptions_list(p_tenant uuid)
returns table (id uuid, lead_id uuid, student text, phone text, plan_id uuid, plan text, months int, start_date date, end_date date, start_batch int,
               amount numeric, paid numeric, pending numeric, source text, note text, cancelled_at timestamptz, status text, days_left int, courses jsonb, created_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select s.id, s.lead_id, concat_ws(' ', l.first_name, l.last_name), l.phone, s.plan_id, pl.name, pl.months, s.start_date, s.end_date, s.start_batch,
         s.amount, pd.paid, greatest(s.amount - pd.paid, 0), s.source, s.note, s.cancelled_at,
         case when s.cancelled_at is not null then 'cancelled'
              when s.end_date < (now() at time zone 'Asia/Kolkata')::date then 'expired'
              when s.end_date <= (now() at time zone 'Asia/Kolkata')::date + 15 then 'expiring'
              when s.start_date > (now() at time zone 'Asia/Kolkata')::date then 'upcoming'
              else 'active' end,
         (s.end_date - (now() at time zone 'Asia/Kolkata')::date)::int,
         coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'tm', pu.tm_status, 'error', pu.tm_error) order by p.name)
                     from public.subscription_grants g join public.products p on p.id = g.product_id left join public.purchases pu on pu.id = g.purchase_id
                    where g.subscription_id = s.id), '[]'::jsonb),
         s.created_at
    from public.subscriptions s join public.subscription_plans pl on pl.id = s.plan_id join public.leads l on l.id = s.lead_id
    cross join lateral (
      -- a TagMango Edition is paid in full on TagMango
      select case when s.source = 'tagmango' then s.amount else coalesce((select sum(amount) from public.subscription_payments sp where sp.subscription_id = s.id), 0) end paid) pd
   where s.tenant_id = p_tenant and private.is_member(p_tenant)
   order by s.end_date desc
$$;
revoke all on function public.subscriptions_list(uuid) from public, anon;
grant execute on function public.subscriptions_list(uuid) to authenticated;

-- Inner Circle: a 1-year plan giving the Inner Circle course
insert into public.subscription_plans (tenant_id, name, months, fixed_courses, price)
select 'a9bcb05d-64c1-4037-8812-e659303ae35e', 'Inner Circle · 1 year', 12,
       coalesce((select array_agg(id) from public.products where tenant_id = 'a9bcb05d-64c1-4037-8812-e659303ae35e' and name ~* 'inner circle'), '{}'), 236000
on conflict (tenant_id, name) do nothing;
