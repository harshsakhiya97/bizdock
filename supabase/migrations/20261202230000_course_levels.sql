-- Course levels (Dr. Amiett Kumar): each course has a level (Masters → Courses), 0 by default, any whole number.
-- A student's level = the highest level among the courses they've bought (kept in lead_totals.top_level, like their
-- other totals). Students → Board has one column per level; leads_page gets p_level to read one column.
-- Only adds (columns, a trigger); every course starts at level 0, so every student starts at 0.
alter table public.products add column level integer not null default 0 check (level >= 0);
alter table public.lead_totals add column top_level integer not null default 0;
create index lead_totals_tenant_level on public.lead_totals (tenant_id, top_level);

-- the student's totals: also their top level
do $$
declare d text;
begin
  d := pg_get_functiondef('private.lead_totals_refresh(uuid)'::regprocedure);
  d := replace(d, 'first_at, last_at, updated_at)', 'first_at, last_at, top_level, updated_at)');
  d := replace(d, E'filter (where p.status = ''active''))[1],\n         now()',
                  E'filter (where p.status = ''active''))[1],\n         coalesce(max(pr.level) filter (where p.status = ''active''), 0),\n         now()');
  d := replace(d, 'from x left join public.purchases p on p.lead_id = x.id',
                  'from x left join public.purchases p on p.lead_id = x.id left join public.products pr on pr.id = p.product_id');
  d := replace(d, 'first_at = excluded.first_at, last_at = excluded.last_at, updated_at = now()',
                  'first_at = excluded.first_at, last_at = excluded.last_at, top_level = excluded.top_level, updated_at = now()');
  if position('top_level = excluded.top_level' in d) = 0 or position('max(pr.level)' in d) = 0 or position('public.products pr' in d) = 0 then
    raise exception 'lead_totals_refresh not patched';
  end if;
  execute d;
end $$;

-- a course's level changed: its buyers' top level again
create or replace function private.course_level_changed() returns trigger
language plpgsql security definer set search_path to '' as $$
begin
  update public.lead_totals t
     set top_level = coalesce((select max(pr.level) from public.purchases p join public.products pr on pr.id = p.product_id
                                where p.lead_id = t.lead_id and p.status = 'active'), 0)
   where t.lead_id in (select p.lead_id from public.purchases p where p.product_id = new.id and p.lead_id is not null);
  return null;
end $$;
create trigger products_level_changed after update of level on public.products
  for each row when (old.level is distinct from new.level) execute function private.course_level_changed();

-- leads_page: one level (Students → Board)
select private.patch_fn(
  'public.leads_page(uuid,text,text,uuid,uuid,text,date,date,uuid,text,integer,integer,uuid,uuid,boolean,uuid[],uuid[],text[],uuid[],text)',
  'public.leads_page(uuid,text,text,uuid,uuid,text,date,date,uuid,text,integer,integer,uuid,uuid,boolean,uuid[],uuid[],text[],uuid[],text)',
  array[
    'p_board text DEFAULT NULL::text)',
    'p_board text DEFAULT NULL::text, p_level integer DEFAULT NULL::integer)',
    't.first_at, t.last_at
      from public.leads l',
    't.first_at, t.last_at, t.top_level
      from public.leads l',
    '       and (p_board is null',
    '       and (p_level is null or coalesce(b.top_level, 0) = p_level)
       and (p_board is null'
  ]);
grant execute on function public.leads_page(uuid,text,text,uuid,uuid,text,date,date,uuid,text,integer,integer,uuid,uuid,boolean,uuid[],uuid[],text[],uuid[],text,integer) to anon, authenticated, service_role;

-- the levels a workspace's courses use (the board's columns), with 0 always there
create or replace function public.course_levels(p_tenant uuid) returns integer[]
language sql stable security definer set search_path to '' as $$
  select case when private.is_member(p_tenant) then
    array(select distinct x from (select 0 x union select level from public.products where tenant_id = p_tenant and kind = 'product') s order by x)
  end
$$;
grant execute on function public.course_levels(uuid) to authenticated;
