-- Bulk lead import (one-off imports of big lists, e.g. Parikshit Sir's webinar sheets): set-based, so 1,000 rows fit in one call.
-- A lead that already exists in the business (same last 10 digits of the phone) is not added again: only its empty email / city
-- are filled, its tags and extra fields are added to. New leads get the source named in the row (else "Other").
-- Runs quiet: no AI insight per lead. Only adds a function; nothing is deleted.
create or replace function public.pk_bulk_import_leads(p_business uuid, p_rows jsonb, p_label text default 'import')
returns jsonb
language plpgsql security definer set search_path to ''
as $$
declare t uuid; me uuid; res jsonb; v_other uuid;
begin
  select b.tenant_id into t from public.businesses b where b.id = p_business and b.is_active;
  if t is null then raise exception 'Pick a business.'; end if;
  if not (private.has_permission(t, 'leads', 'add') and private.can_access_business(p_business)) then
    raise exception 'You don’t have permission to import leads here.';
  end if;
  if jsonb_array_length(coalesce(p_rows, '[]')) > 2000 then raise exception 'Import up to 2,000 rows at a time.'; end if;
  perform set_config('bizdock.quiet', '1', true);
  me := private.my_member_id(t);
  select s.id into v_other from public.lead_sources s where s.tenant_id = t and s.name = 'Other' limit 1;

  with r0 as (
    select e.value d, e.ordinality o, right(regexp_replace(coalesce(e.value ->> 'phone', ''), '\D', '', 'g'), 10) ph
    from jsonb_array_elements(coalesce(p_rows, '[]')) with ordinality e
  ),
  r as (
    select distinct on (ph) ph, d,
           nullif(trim(coalesce(d ->> 'name', '')), '') full_n,
           nullif(lower(trim(coalesce(d ->> 'email', ''))), '') em,
           nullif(trim(coalesce(d ->> 'city', '')), '') ct,
           nullif(trim(coalesce(d ->> 'lead_source', '')), '') sname,
           private.tag_list(d ->> 'tags') tg,
           coalesce((select jsonb_object_agg(k, v) from jsonb_each(d) x(k, v)
                     where k not in ('name', 'phone', 'email', 'city', 'lead_source', 'tags', 'created_on') and coalesce(trim(v #>> '{}'), '') <> ''), '{}') ex,
           case when coalesce(d ->> 'created_on', '') ~ '^\d{4}-\d{2}-\d{2}$' then ((d ->> 'created_on')::date + time '11:00') at time zone 'Asia/Kolkata' end created_on
    from r0 where length(ph) = 10 and nullif(trim(coalesce(d ->> 'name', '')), '') is not null
    order by ph, o desc
  ),
  m as (
    select r.*, x.id lead_id
    from r left join lateral (
      select l.id from public.leads l
      where l.tenant_id = t and l.business_id = p_business and not l.is_archived
        and right(regexp_replace(l.phone, '\D', '', 'g'), 10) = r.ph
      order by l.created_at limit 1
    ) x on true
  ),
  upd as (
    update public.leads l set
      email = coalesce(nullif(l.email, ''), m.em),
      city = coalesce(nullif(l.city, ''), m.ct),
      extra = coalesce(l.extra, '{}') || m.ex,
      tags = (select coalesce(array_agg(distinct z), '{}') from unnest(coalesce(l.tags, '{}') || m.tg) z)
    from m where l.id = m.lead_id
    returning l.id
  ),
  ins as (
    insert into public.leads (tenant_id, business_id, first_name, last_name, phone, email, city, source_id, tags, extra, created_by, created_at)
    select t, p_business, split_part(m.full_n, ' ', 1), nullif(trim(substr(m.full_n, length(split_part(m.full_n, ' ', 1)) + 1)), ''),
           m.ph, m.em, m.ct,
           coalesce((select s.id from public.lead_sources s where s.tenant_id = t and lower(s.name) = lower(m.sname) limit 1), v_other),
           m.tg, m.ex, me, coalesce(m.created_on, now())
    from m where m.lead_id is null
    returning id
  ),
  act as (
    insert into public.lead_activities (tenant_id, lead_id, kind, note, member_id)
    select t, ins.id, 'imported', 'Imported (' || p_label || ')', me from ins
    union all
    select t, upd.id, 'imported', 'Updated by an import (' || p_label || ')', me from upd
    returning 1
  )
  select jsonb_build_object(
    'created', (select count(*) from ins),
    'updated', (select count(*) from upd),
    'skipped', jsonb_array_length(coalesce(p_rows, '[]')) - (select count(*) from r),
    'activities', (select count(*) from act)
  ) into res;
  return res;
end $$;
revoke all on function public.pk_bulk_import_leads(uuid, jsonb, text) from public, anon;
grant execute on function public.pk_bulk_import_leads(uuid, jsonb, text) to authenticated;
