-- A subscription's own course list (default: its plan's), and courses not on TagMango yet ("coming later", by name):
-- when TagMango creates a course with that name, everyone whose subscription lists it gets it.
alter table public.subscription_plans add column if not exists upcoming_courses text[] not null default '{}';
alter table public.subscriptions add column if not exists courses uuid[];           -- null = the plan's fixed courses
alter table public.subscriptions add column if not exists upcoming_courses text[];  -- null = the plan's

create or replace function private.subscription_courses(p_sub uuid) returns setof uuid
language sql stable security definer set search_path = '' as $$
  select p.id from public.subscriptions s join public.subscription_plans pl on pl.id = s.plan_id
    join public.products p on p.tenant_id = s.tenant_id
   where s.id = p_sub
     and (p.id = any (coalesce(s.courses, pl.fixed_courses))
          or lower(trim(p.name)) = any (select lower(trim(x)) from unnest(coalesce(s.upcoming_courses, pl.upcoming_courses)) x)
          or (pl.series_group is not null and s.start_batch is not null and p.course_group = pl.series_group
              and private.batch_no(p.name) between s.start_batch and s.start_batch + pl.months - 1))
$$;

-- any new course (or a renamed / regrouped one): give it to the subscriptions that cover it
create or replace function private.subscription_new_course() returns trigger language plpgsql security definer set search_path = '' as $$
declare s record;
begin
  for s in select su.id from public.subscriptions su join public.subscription_plans pl on pl.id = su.plan_id
            where su.tenant_id = new.tenant_id and su.cancelled_at is null and su.end_date >= (now() at time zone 'Asia/Kolkata')::date
              and (new.id = any (coalesce(su.courses, pl.fixed_courses))
                   or lower(trim(new.name)) = any (select lower(trim(x)) from unnest(coalesce(su.upcoming_courses, pl.upcoming_courses)) x)
                   or (pl.series_group is not null and new.course_group = pl.series_group)) loop
    perform private.subscription_grant(s.id);
  end loop;
  return null;
end $$;
drop trigger if exists products_subscription_grant on public.products;
create trigger products_subscription_grant after insert or update of name, course_group on public.products for each row
  execute function private.subscription_new_course();
