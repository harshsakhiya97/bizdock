-- Major courses on the Dashboard (Amiett): courses grouped (Sampann Sadhana, Academy, Inner Circle, Magic of Gratitude),
-- each with its students (bought any course in the group) and leads (a failed TagMango checkout for it, not bought).

alter table public.products add column if not exists course_group text;

-- failed / unpaid checkouts read from TagMango's transactions
create table if not exists public.course_checkouts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  lead_id uuid not null references public.leads(id) on delete cascade,
  product_id uuid references public.products(id) on delete set null,
  status text not null,
  amount numeric,
  currency text,
  attempted_at timestamptz not null,
  external_ref text not null,
  created_at timestamptz not null default now(),
  unique (tenant_id, external_ref)
);
create index if not exists course_checkouts_product on public.course_checkouts (product_id);
create index if not exists course_checkouts_lead on public.course_checkouts (lead_id);
alter table public.course_checkouts enable row level security;
drop policy if exists "course_checkouts: read" on public.course_checkouts;
create policy "course_checkouts: read" on public.course_checkouts for select to authenticated using (private.is_member(tenant_id));

-- the four groups, from the course names
update public.products set course_group = case
    when name ~* 'sampann sadhana' then 'Sampann Sadhana'
    when name ~* 'manifest anything academy' then 'Academy'
    when name ~* 'inner circle' then 'Inner Circle'
    when name ~* 'magic of gratitude' then 'Magic of Gratitude' end
 where tenant_id = 'a9bcb05d-64c1-4037-8812-e659303ae35e' and course_group is null
   and name ~* 'sampann sadhana|manifest anything academy|inner circle|magic of gratitude';

-- a new course joins the group whose name it carries (e.g. "Batch 31: Sampann Sadhana")
create or replace function private.course_group_auto() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.course_group is null and new.name is not null then
    select g into new.course_group from (
      select distinct course_group g from public.products where tenant_id = new.tenant_id and course_group is not null) x
     where new.name ilike '%' || g || '%' or (g = 'Academy' and new.name ilike '%academy%')
     order by length(g) desc limit 1;
  end if;
  return new;
end $$;
drop trigger if exists products_course_group on public.products;
create trigger products_course_group before insert on public.products for each row execute function private.course_group_auto();

-- remember a TagMango checkout that wasn't paid
create or replace function private.tm_note_checkout(p_tenant uuid, p_lead uuid, r jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_lead is null or r->>'id' is null then return; end if;
  insert into public.course_checkouts (tenant_id, lead_id, product_id, status, amount, currency, attempted_at, external_ref)
  values (p_tenant, p_lead,
          (select id from public.products where tenant_id = p_tenant and source = 'tagmango' and external_ref = r->'mango'->>'_id' limit 1),
          coalesce(r->>'status', 'unknown'), (r->'payment'->>'chargedAmount')::numeric, r->'payment'->>'currency',
          coalesce((r->>'occurredAt')::timestamptz, now()), 'tagmango:' || (r->>'id'))
  on conflict (tenant_id, external_ref) do update set status = excluded.status;
end $$;

-- the import saves unpaid checkouts too (it only read paid ones)
do $$
declare d text := pg_get_functiondef('public.tagmango_import'::regproc);
        a text := E'        n_students := n_students + 1;\n      end if;\n    end if;\n  end loop;';
begin
  if position('tm_note_checkout' in d) = 0 then
    if position(a in d) = 0 then raise exception 'tagmango_import changed; patch by hand'; end if;
    execute replace(d, a, E'        n_students := n_students + 1;\n      elsif r->>''status'' is distinct from ''completed'' then\n        perform private.tm_note_checkout(p_tenant, l.lead_id, r);\n      end if;\n    end if;\n  end loop;');
  end if;
end $$;

-- the Dashboard cards: per group, students, leads, revenue
create or replace function public.course_group_stats(p_tenant uuid)
returns table (course_group text, courses int, students int, leads int, revenue numeric)
language sql stable security definer set search_path = '' as $$
  with g as (select id, course_group from public.products where tenant_id = p_tenant and course_group is not null),
  s as (
    select g.course_group, pu.lead_id, pu.total_amount from public.purchases pu join g on g.id = pu.product_id
     where pu.tenant_id = p_tenant and pu.status = 'active'),
  l as (
    select distinct g.course_group, c.lead_id from public.course_checkouts c join g on g.id = c.product_id
     where c.tenant_id = p_tenant
       and not exists (select 1 from s where s.course_group = g.course_group and s.lead_id = c.lead_id))
  select x.course_group,
         (select count(*)::int from g where g.course_group = x.course_group),
         (select count(distinct lead_id)::int from s where s.course_group = x.course_group),
         (select count(*)::int from l where l.course_group = x.course_group),
         coalesce((select sum(total_amount) from s where s.course_group = x.course_group), 0)
    from (select distinct course_group from g) x
   where private.is_member(p_tenant)
   order by 3 desc
$$;

-- one group's people: students (with the group's courses they bought) or leads (their unpaid checkouts)
create or replace function public.course_group_people(p_tenant uuid, p_group text, p_kind text default 'students', p_q text default null,
  p_limit int default 50, p_offset int default 0)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare q text := nullif(trim(coalesce(p_q, '')), ''); res jsonb;
begin
  if not private.is_member(p_tenant) then return jsonb_build_object('total', 0, 'rows', '[]'::jsonb); end if;
  if p_kind = 'leads' then
    with g as (select id, name from public.products where tenant_id = p_tenant and course_group = p_group),
    bought as (select distinct pu.lead_id from public.purchases pu join g on g.id = pu.product_id where pu.tenant_id = p_tenant and pu.status = 'active'),
    x as (
      select c.lead_id, count(*) tries, max(c.attempted_at) last_at,
             (array_agg(g.name order by c.attempted_at desc))[1] course,
             (array_agg(c.amount order by c.attempted_at desc))[1] amount,
             (array_agg(c.currency order by c.attempted_at desc))[1] currency
        from public.course_checkouts c join g on g.id = c.product_id
       where c.tenant_id = p_tenant and c.lead_id not in (select lead_id from bought)
       group by c.lead_id),
    f as (
      select x.*, ld.first_name, ld.last_name, ld.phone, ld.email, ld.city from x join public.leads ld on ld.id = x.lead_id
       where q is null or concat_ws(' ', ld.first_name, ld.last_name, ld.phone, ld.email, ld.city) ilike '%' || q || '%')
    select jsonb_build_object('total', (select count(*) from f),
      'rows', coalesce((select jsonb_agg(to_jsonb(y)) from (select * from f order by last_at desc limit p_limit offset p_offset) y), '[]'::jsonb))
      into res;
  else
    with g as (select id, name from public.products where tenant_id = p_tenant and course_group = p_group),
    x as (
      select pu.lead_id, count(*) purchases, sum(pu.total_amount) paid, min(pu.purchase_date) first_date, max(pu.purchase_date) last_date,
             string_agg(distinct g.name, ' · ') courses
        from public.purchases pu join g on g.id = pu.product_id
       where pu.tenant_id = p_tenant and pu.status = 'active'
       group by pu.lead_id),
    f as (
      select x.*, ld.first_name, ld.last_name, ld.phone, ld.email, ld.city from x join public.leads ld on ld.id = x.lead_id
       where q is null or concat_ws(' ', ld.first_name, ld.last_name, ld.phone, ld.email, ld.city) ilike '%' || q || '%')
    select jsonb_build_object('total', (select count(*) from f),
      'rows', coalesce((select jsonb_agg(to_jsonb(y)) from (select * from f order by last_date desc, lead_id limit p_limit offset p_offset) y), '[]'::jsonb))
      into res;
  end if;
  return res;
end $$;

revoke all on function public.course_group_stats(uuid) from public, anon;
revoke all on function public.course_group_people(uuid, text, text, text, int, int) from public, anon;
grant execute on function public.course_group_stats(uuid) to authenticated;
grant execute on function public.course_group_people(uuid, text, text, text, int, int) to authenticated;
revoke all on function private.tm_note_checkout(uuid, uuid, jsonb) from public, anon, authenticated;

-- the group counts read purchases by course
create index if not exists purchases_product_active on public.purchases (product_id) include (lead_id, total_amount, purchase_date) where status = 'active';
