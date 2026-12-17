-- Webinars: a date's registrations split into students (bought a course from us before they registered) and new people
-- (never bought), for retargeting. Same purchase rules as the reports. People lists: mgmt_report_people kind 'wreg'
-- (p_a = event id, p_b = 'student' | 'new' | 'all').
create or replace function private.webinar_reg_students(p_event uuid)
returns table (lead_id uuid, registered date, is_student boolean, courses int, last_course text, last_d date)
language sql stable security definer set search_path = '' as $$
  select r.lead_id, r.created_at::date,
         count(pu.id) > 0,
         count(distinct pu.product_id)::int,
         (array_agg(pr.name order by pu.purchase_date desc) filter (where pu.id is not null))[1],
         max(pu.purchase_date)
    from public.webinar_registrations r
    left join public.purchases pu on pu.lead_id = r.lead_id and pu.status = 'active' and coalesce(pu.access_kind, 'course') = 'course'
         and pu.tm_revoked_at is null and coalesce(pu.notes, '') not ilike 'Included free on TagMango%'
         and pu.purchase_date <= (r.created_at at time zone 'Asia/Kolkata')::date
    left join public.products pr on pr.id = pu.product_id
   where r.event_id = p_event and r.moved_to_event is null
   group by r.lead_id, r.created_at
$$;

create or replace function public.webinar_reg_students(p_event uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_tenant uuid; res jsonb;
begin
  select e.tenant_id into v_tenant from public.events e where e.id = p_event;
  if v_tenant is null or not (private.is_member(v_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  select jsonb_build_object('all', count(*), 'students', count(*) filter (where x.is_student), 'new', count(*) filter (where not x.is_student))
    into res from private.webinar_reg_students(p_event) x;
  return res;
end $$;
grant execute on function public.webinar_reg_students(uuid) to authenticated;

do $$
declare d text;
  anchor text := E'    union all\n    select si.lead_id, si.joined, null::numeric,';
begin
  select pg_get_functiondef('public.mgmt_report_people(uuid, text, text, text, date, date)'::regprocedure) into d;
  if position(anchor in d) = 0 then raise exception 'mgmt_report_people: anchor not found'; end if;
  d := replace(d, anchor, E'    union all\n'
    || E'    select ws.lead_id, ws.registered, null::numeric,\n'
    || E'           case when ws.is_student then ''Student: '' || ws.courses || '' course(s), last '' || coalesce(ws.last_course, '''') || '' on '' || to_char(ws.last_d, ''DD Mon YYYY'')\n'
    || E'                else ''New: never bought from us'' end\n'
    || E'      from private.webinar_reg_students(case when p_kind = ''wreg'' then p_a::uuid end) ws\n'
    || E'      join public.events we on we.id = (case when p_kind = ''wreg'' then p_a::uuid end) and we.tenant_id = p_tenant\n'
    || E'     where p_kind = ''wreg'' and (coalesce(p_b, ''all'') = ''all'' or (p_b = ''student'' and ws.is_student) or (p_b = ''new'' and not ws.is_student))\n'
    || anchor);
  execute d;
end $$;
