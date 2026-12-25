-- Webinar → Participants → Select courses: leave out the students who also have some other courses
-- (e.g. every Diamond student, but not those who have Ashtavinayak). Empty = no one left out (every other client).
alter table public.webinars add column if not exists audience_exclude_courses uuid[] not null default '{}';

-- how many: students of the picked courses, those of them left out, and who's left
create or replace function public.webinar_audience_count_ex(p_tenant uuid, p_products uuid[], p_exclude uuid[] default '{}')
returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare v_all int; v_out int;
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  with s as (
    select distinct l.id
      from public.purchases p join public.leads l on l.id = p.lead_id
     where p.tenant_id = p_tenant and p.status = 'active' and p.product_id = any (coalesce(p_products, '{}'))
       and not l.is_archived and (coalesce(l.email, '') <> '' or coalesce(l.phone, '') <> ''))
  select count(*)::int,
         count(*) filter (where exists (select 1 from public.purchases x where x.tenant_id = p_tenant and x.lead_id = s.id
                                          and x.status = 'active' and x.product_id = any (coalesce(p_exclude, '{}'))))::int
    into v_all, v_out from s;
  return jsonb_build_object('students', v_all, 'left_out', v_out, 'count', v_all - v_out);
end $$;
grant execute on function public.webinar_audience_count_ex(uuid, uuid[], uuid[]) to authenticated;

-- the every-minute job: the same students, without those who have a left-out course
do $$
declare def text;
begin
  def := pg_get_functiondef('private.webinar_audience_tick()'::regprocedure);
  if position('audience_exclude_courses' in def) = 0 then
    def := replace(def,
      'and not exists (select 1 from public.webinar_registrations r where r.event_id = ev.id and r.lead_id = l.id)',
      'and not exists (select 1 from public.purchases x where x.tenant_id = w.tenant_id and x.lead_id = l.id and x.status = ''active''
                          and x.product_id = any (coalesce(w.audience_exclude_courses, ''{}'')))
         and not exists (select 1 from public.webinar_registrations r where r.event_id = ev.id and r.lead_id = l.id)');
    if position('audience_exclude_courses' in def) = 0 then raise exception 'webinar_audience_tick: text not found'; end if;
    execute def;
  end if;
end $$;
