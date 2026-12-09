-- TagMango: services vs courses. A service ("mango", our products table) is what people buy; a course is the content
-- (recordings) inside, opened by every service linked to it. TagMango's /external/courses lists each course with its
-- services. Synced by the tagmango function (with the services), saved by tagmango_courses_import.
create table if not exists public.tm_courses (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  external_ref text not null,
  title text not null,
  description text,
  cover_image text,
  is_published boolean,
  synced_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (tenant_id, external_ref)
);
create table if not exists public.tm_course_services (
  course_id uuid not null references public.tm_courses(id) on delete cascade,
  product_id uuid not null references public.products(id) on delete cascade,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  -- false: TagMango no longer lists this service for the course (kept, never deleted)
  active boolean not null default true,
  primary key (course_id, product_id)
);
create index if not exists tm_course_services_product on public.tm_course_services (product_id);
alter table public.tm_courses enable row level security;
alter table public.tm_course_services enable row level security;
drop policy if exists "tm_courses: members read" on public.tm_courses;
create policy "tm_courses: members read" on public.tm_courses for select to authenticated using (private.is_member(tenant_id));
drop policy if exists "tm_course_services: members read" on public.tm_course_services;
create policy "tm_course_services: members read" on public.tm_course_services for select to authenticated using (private.is_member(tenant_id));
grant select on public.tm_courses, public.tm_course_services to authenticated;

-- one page of TagMango courses: add / update each course and set its services (links only to services we have)
create or replace function public.tagmango_courses_import(p_tenant uuid, p_rows jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare r jsonb; v_id uuid; n int := 0;
begin
  for r in select * from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) loop
    if coalesce(r->>'_id', '') = '' then continue; end if;
    insert into public.tm_courses as c (tenant_id, external_ref, title, description, cover_image, is_published, synced_at)
    values (p_tenant, r->>'_id', coalesce(nullif(trim(r->>'title'), ''), 'Course'), nullif(r->>'description', ''), nullif(r->>'coverImage', ''),
            (r->>'isPublished')::boolean, now())
    on conflict (tenant_id, external_ref) do update
      set title = excluded.title, description = excluded.description, cover_image = excluded.cover_image,
          is_published = excluded.is_published, synced_at = now()
    returning c.id into v_id;
    n := n + 1;
    -- its services as TagMango lists them now: new links added, the ones no longer listed marked inactive (not deleted)
    insert into public.tm_course_services as l (course_id, product_id, tenant_id, active)
    select distinct v_id, p.id, p_tenant, true
      from jsonb_array_elements(coalesce(r->'mangoes', '[]'::jsonb)) m
      join public.products p on p.tenant_id = p_tenant and p.source = 'tagmango' and p.external_ref = m->>'_id'
    on conflict (course_id, product_id) do update set active = true;
    update public.tm_course_services l set active = false
     where l.course_id = v_id and l.active
       and not exists (select 1 from jsonb_array_elements(coalesce(r->'mangoes', '[]'::jsonb)) m
                         join public.products p on p.tenant_id = p_tenant and p.source = 'tagmango' and p.external_ref = m->>'_id'
                        where p.id = l.product_id);
  end loop;
  return jsonb_build_object('courses', n);
end $$;
revoke all on function public.tagmango_courses_import(uuid, jsonb) from public, anon, authenticated;

-- the Courses page: each course, its services and how many students can open it (anyone with an active purchase of
-- one of its services; each person once)
create or replace function public.tm_course_list(p_tenant uuid)
returns table (id uuid, title text, is_published boolean, services jsonb, students bigint, synced_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select c.id, c.title, c.is_published,
         coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name) order by p.name)
                     from public.tm_course_services cs join public.products p on p.id = cs.product_id where cs.course_id = c.id and cs.active), '[]'::jsonb),
         (select count(distinct pu.lead_id) from public.tm_course_services cs
            join public.purchases pu on pu.product_id = cs.product_id and pu.status = 'active' and pu.lead_id is not null
           where cs.course_id = c.id and cs.active),
         c.synced_at
    from public.tm_courses c
   where c.tenant_id = p_tenant and private.is_member(p_tenant)
   order by c.title
$$;
revoke all on function public.tm_course_list(uuid) from public, anon;
grant execute on function public.tm_course_list(uuid) to authenticated;

-- one course's services with their own student counts
create or replace function public.tm_course_services_stats(p_tenant uuid, p_course uuid)
returns table (product_id uuid, name text, students bigint, revenue numeric)
language sql stable security definer set search_path = '' as $$
  select p.id, p.name, count(distinct pu.lead_id), coalesce(sum(pu.total_amount), 0)
    from public.tm_course_services cs
    join public.products p on p.id = cs.product_id
    left join public.purchases pu on pu.product_id = p.id and pu.status = 'active' and pu.lead_id is not null
   where cs.course_id = p_course and cs.active and cs.tenant_id = p_tenant and private.is_member(p_tenant)
   group by p.id, p.name
   order by 3 desc, 2
$$;
revoke all on function public.tm_course_services_stats(uuid, uuid) from public, anon;
grant execute on function public.tm_course_services_stats(uuid, uuid) to authenticated;

-- Dr. Amiett Kumar: side menu Courses → Services and Courses (Masters → Courses moves there)
update public.tenants set extra_pages = extra_pages || array['/services','/courses']::text[]
 where id = 'a9bcb05d-64c1-4037-8812-e659303ae35e' and not ('/services' = any(extra_pages));
