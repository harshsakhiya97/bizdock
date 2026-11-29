-- TagMango: events TagMango sends (webhooks) → enquiries, students, purchases, courses; every event is logged.
create table if not exists public.tagmango_events (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  integration_id uuid references public.integrations(id) on delete set null,
  event text not null,
  status text not null default 'ok' check (status in ('ok','skipped','error')),
  subscriber_id text,
  name text,
  email text,
  phone text,
  course text,
  order_id text,
  order_status text,
  amount numeric,
  lead_id uuid references public.leads(id) on delete set null,
  purchase_id uuid references public.purchases(id) on delete set null,
  result text,
  payload jsonb not null default '{}'::jsonb,
  received_at timestamptz not null default now()
);
create index if not exists tagmango_events_tenant_time on public.tagmango_events (tenant_id, received_at desc);
alter table public.tagmango_events enable row level security;
create policy "tagmango_events: members read" on public.tagmango_events for select using (private.is_member(tenant_id) or private.is_platform_owner());

-- a purchase / course that came from another system (TagMango order id, TagMango course name)
alter table public.purchases add column if not exists external_ref text;
create unique index if not exists purchases_external_ref on public.purchases (tenant_id, external_ref) where external_ref is not null;
alter table public.products add column if not exists source text;
alter table public.products add column if not exists external_ref text;
create unique index if not exists products_external_ref on public.products (tenant_id, source, external_ref) where external_ref is not null;

-- Dr. Amiett Kumar: one course business (enquiries, students and purchases belong to a business) and a TagMango source
insert into public.businesses (tenant_id, name, type, is_active, sort_order)
select t.id, 'Manifest Anything', 'WEBINAR', true, 1 from public.tenants t
 where t.tenant_key = 'tk_a037dadb8def6783' and not exists (select 1 from public.businesses b where b.tenant_id = t.id);
insert into public.lead_sources (tenant_id, name, is_active, sort_order)
select t.id, 'TagMango', true, 0 from public.tenants t
 where t.tenant_key = 'tk_a037dadb8def6783' and not exists (select 1 from public.lead_sources s where s.tenant_id = t.id and s.name = 'TagMango');
-- Enquiries leaves out students (they're under Students); courses come only from TagMango
update public.tenants set extra_pages = array_append(extra_pages, 'leads-without-customers')
 where tenant_key = 'tk_a037dadb8def6783' and not ('leads-without-customers' = any (coalesce(extra_pages, '{}')));
update public.tenants set extra_pages = array_append(extra_pages, 'courses-from-tagmango')
 where tenant_key = 'tk_a037dadb8def6783' and not ('courses-from-tagmango' = any (coalesce(extra_pages, '{}')));
