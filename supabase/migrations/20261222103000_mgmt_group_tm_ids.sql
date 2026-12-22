-- Reports (Dr. Amiett Kumar): "Advanced courses" and "Other courses" knew their courses by exact name, so a course renamed on
-- TagMango (22 Dec: Advanced NLP, the Method, Vision Board 2027) fell out of Advanced and into Other. They now go by the
-- TagMango id: private.mgmt_group_courses keeps each id with its current name, and a rename on products updates it.
-- Only additions: one table, one trigger; mgmt_group_match keeps its old names too.

create table if not exists private.mgmt_group_courses (
  grp text not null,            -- 'adv' = Advanced courses; 'own' = has its own report (left out of Other courses)
  external_ref text not null,   -- the TagMango id (products.external_ref)
  name text,                    -- the product's current name (kept by the trigger below)
  primary key (grp, external_ref)
);
create index if not exists mgmt_group_courses_name on private.mgmt_group_courses (grp, name);

insert into private.mgmt_group_courses (grp, external_ref) values
  ('adv', '6922b925ed965f89e19979df'),  -- Advanced NLP: Neuro-Linguistic Programming (Complete) Masterclass
  ('adv', '6922aafd0d4011747d14f227'),  -- Advanced Law of Attraction & Manifestation Course
  ('adv', '694f889b993edfd841067d61'),  -- Advanced Ho`oponopono Masterclass
  ('adv', '69e2112b7ed6c4b90403077e'),  -- The NLP Decode: 7 Day Framework to Reset Your Life
  ('adv', '6922aad6ac0db051f94d5850'),  -- Advanced Art of Money Manifestation
  ('own', '6aa24faab7f628c4ef637506'),  -- The Manifest Anything Method (Method report)
  ('own', '6afbf0c68f63f600c9a43050'),  -- Vision Board 2027 (Vision Board report)
  ('own', '69423e18a4446e7bbb493e8d')   -- Power of Vision Board (Vision Board 2026)
on conflict do nothing;

update private.mgmt_group_courses g set name = p.name
  from public.products p where p.external_ref = g.external_ref and p.source = 'tagmango';

create or replace function private.mgmt_group_courses_sync() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.external_ref is not null and new.name is distinct from old.name then
    update private.mgmt_group_courses set name = new.name where external_ref = new.external_ref and name is distinct from new.name;
  end if;
  return new;
end $$;

drop trigger if exists products_mgmt_group_courses on public.products;
create trigger products_mgmt_group_courses after update of name on public.products
  for each row execute function private.mgmt_group_courses_sync();

create or replace function private.mgmt_group_match(p_group text, p_name text, p_cg text)
 returns boolean
 language sql
 stable
 set search_path to ''
as $function$
  select case p_group
    when 'dm' then coalesce(p_name, '') ilike 'Dark Meditation%'
    when 'as' then coalesce(p_name, '') ~* '^\s*Aadhy[a]+\s+Shakti'
    when 'adv' then coalesce(p_name, '') in ('Advanced NLP: Neuro-Linguistic Programming Complete Masterclass', 'Advanced Law of Attraction & Manifestation Course',
                                             'Advanced Ho`oponopono Masterclass',
                                             'The NLP Decode: 7 Day Framework to Reset Your Life', 'Advanced Art of Money Manifestation')
                    or exists (select 1 from private.mgmt_group_courses g where g.grp = 'adv' and g.name = p_name)
    when 'other' then not (private.mgmt_prog_match('ss', p_name, p_cg) or private.mgmt_prog_match('dmm', p_name, p_cg) or private.mgmt_prog_match('mog', p_name, p_cg)
                           or coalesce(p_cg, '') in ('Academy', 'Inner Circle') or coalesce(p_name, '') in ('VISION BOARD 2027', 'Power of Vision Board')
                           or coalesce(p_name, '') ilike 'MAA:%' or coalesce(p_name, '') ilike 'Dark Meditation%' or coalesce(p_name, '') ~* '^\s*Aadhy[a]+\s+Shakti'
                           or coalesce(p_name, '') in ('Advanced NLP: Neuro-Linguistic Programming Complete Masterclass', 'Advanced Law of Attraction & Manifestation Course',
                                             'Advanced Ho`oponopono Masterclass', 'The Manifest Anything Method | Advanced Law of Attraction & Manifestation Program',
                                             'The NLP Decode: 7 Day Framework to Reset Your Life', 'Advanced Art of Money Manifestation')
                           or exists (select 1 from private.mgmt_group_courses g where g.name = p_name))
    else false end
$function$;
