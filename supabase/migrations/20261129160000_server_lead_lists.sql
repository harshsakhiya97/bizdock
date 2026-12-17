-- Server-side Enquiries / Students lists: one page at a time, searched, filtered, sorted and counted in the database.
create extension if not exists pg_trgm with schema extensions;

-- each person's purchases, kept up to date (Students reads these instead of every purchase)
create table if not exists public.lead_totals (
  lead_id uuid primary key references public.leads(id) on delete cascade,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  purchases int not null default 0,
  billed numeric not null default 0,
  paid numeric not null default 0,
  first_date date,
  last_date date,
  last_course text,
  updated_at timestamptz not null default now()
);
create index if not exists lead_totals_tenant on public.lead_totals (tenant_id, paid);
alter table public.lead_totals enable row level security;
create policy "lead_totals: members read" on public.lead_totals for select using (private.is_member(tenant_id) or private.is_platform_owner());

create or replace function private.lead_totals_refresh(p_lead uuid) returns void
language sql security definer set search_path to '' as $$
  insert into public.lead_totals (lead_id, tenant_id, purchases, billed, paid, first_date, last_date, last_course, updated_at)
  select l.id, l.tenant_id,
         count(p.id) filter (where p.status = 'active'),
         coalesce(sum(p.total_amount) filter (where p.status = 'active'), 0),
         coalesce(sum(p.paid_amount) filter (where p.status = 'active'), 0),
         min(p.purchase_date) filter (where p.status = 'active' and p.paid_amount > 0),
         max(p.purchase_date) filter (where p.status = 'active'),
         (array_agg(p.name order by p.purchase_date desc, p.created_at desc) filter (where p.status = 'active'))[1],
         now()
    from public.leads l left join public.purchases p on p.lead_id = l.id
   where l.id = p_lead
   group by l.id, l.tenant_id
  on conflict (lead_id) do update set purchases = excluded.purchases, billed = excluded.billed, paid = excluded.paid,
    first_date = excluded.first_date, last_date = excluded.last_date, last_course = excluded.last_course, updated_at = now();
$$;

create or replace function private.lead_totals_on_purchase() returns trigger
language plpgsql security definer set search_path to '' as $$
begin
  if tg_op in ('INSERT', 'UPDATE') and new.lead_id is not null then perform private.lead_totals_refresh(new.lead_id); end if;
  if tg_op in ('UPDATE', 'DELETE') and old.lead_id is not null and (tg_op = 'DELETE' or old.lead_id is distinct from new.lead_id) then
    perform private.lead_totals_refresh(old.lead_id);
  end if;
  return null;
end $$;
drop trigger if exists purchases_lead_totals on public.purchases;
create trigger purchases_lead_totals after insert or update or delete on public.purchases for each row execute function private.lead_totals_on_purchase();

-- search across name, phone, email and city
create index if not exists leads_search_trgm on public.leads using gin (
  (lower(coalesce(first_name, '') || ' ' || coalesce(last_name, '') || ' ' || coalesce(phone, '') || ' ' || coalesce(email, '') || ' ' || coalesce(city, ''))) extensions.gin_trgm_ops);

-- public.leads_page(p_tenant, p_mode 'enquiries' | 'students', p_q, p_source, p_owner, p_temp, p_from, p_to, p_course, p_sort,
--   p_offset, p_limit, p_business, p_sub, p_archived) → { total, rows, stats }; same access as the leads list.
-- Full definition: select pg_get_functiondef('public.leads_page'::regproc);  (applied on the live project 29 Nov 2026)

-- backfill: select private.lead_totals_refresh(lead_id) from (select distinct lead_id from public.purchases where lead_id is not null) x;
-- Dr. Amiett Kumar: update public.tenants set extra_pages = array_append(extra_pages, 'server-lists') where tenant_key = 'tk_a037dadb8def6783';
