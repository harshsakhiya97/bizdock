-- Leads / Students lists with a Tags filter (Parikshit Sir first): public.leads_page_tagged = public.leads_page plus p_tags
-- (a lead with any of the tags picked). public.leads_page is shared by every workspace and stays as it is.
-- public.lead_tag_options: the tags used in a workspace, with how many leads have each.
-- Only adds functions.
create or replace function public.leads_page_tagged(p_tenant uuid, p_mode text, p_q text DEFAULT NULL::text, p_source uuid DEFAULT NULL::uuid, p_owner uuid DEFAULT NULL::uuid, p_temp text DEFAULT NULL::text, p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date, p_course uuid DEFAULT NULL::uuid, p_sort text DEFAULT 'newest'::text, p_offset integer DEFAULT 0, p_limit integer DEFAULT 25, p_business uuid DEFAULT NULL::uuid, p_sub uuid DEFAULT NULL::uuid, p_archived boolean DEFAULT false, p_sources uuid[] DEFAULT NULL::uuid[], p_owners uuid[] DEFAULT NULL::uuid[], p_temps text[] DEFAULT NULL::text[], p_courses uuid[] DEFAULT NULL::uuid[], p_board text DEFAULT NULL::text, p_level integer DEFAULT NULL::integer, p_tags text[] DEFAULT NULL::text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_all boolean := private.is_platform_owner();
  v_scope text; v_biz uuid[]; v_team uuid[]; v_me uuid;
  v_q text := nullif(lower(trim(coalesce(p_q, ''))), '');
  v_digits text := nullif(regexp_replace(coalesce(p_q, ''), '\D', '', 'g'), '');
  v_end_today timestamptz := (date_trunc('day', now() at time zone 'Asia/Kolkata') + interval '1 day') at time zone 'Asia/Kolkata';
  v_lim int := least(greatest(coalesce(p_limit, 25), 1), 10000);
  v_any_buy boolean := exists (select 1 from public.tenants t where t.id = p_tenant and 'courses-from-tagmango' = any (coalesce(t.extra_pages, '{}')));
  res jsonb;
begin
  v_scope := case when v_all then 'all' else coalesce(private.lead_scope(p_tenant), 'none') end;
  if v_scope = 'none' then return jsonb_build_object('total', 0, 'rows', '[]'::jsonb, 'stats', '{}'::jsonb); end if;
  select coalesce(array_agg(b.id), '{}') into v_biz from public.businesses b
   where b.tenant_id = p_tenant and (p_business is null or b.id = p_business) and (v_all or private.can_access_business(b.id));
  v_me := private.my_member_id(p_tenant);
  if v_scope = 'team' then select coalesce(array_agg(x), '{}') into v_team from private.my_team(p_tenant) x; end if;

  with base as (
    select l.*, t.purchases, t.billed, t.paid, t.first_date, t.last_date, t.last_course, t.first_at, t.last_at, t.top_level
      from public.leads l
      left join public.lead_totals t on t.lead_id = l.id
     where l.tenant_id = p_tenant and l.is_archived = coalesce(p_archived, false)
       and l.business_id = any (v_biz)
       and (p_sub is null or l.sub_business_id = p_sub)
       and (l.sub_business_id is null or v_all or private.can_access_sub(l.business_id, l.sub_business_id))
       and case v_scope when 'all' then true when 'team' then l.owner_id is null or l.owner_id = any (v_team) when 'own' then l.owner_id = v_me else false end
       and case when p_mode = 'students' then (coalesce(t.paid, 0) > 0 or (v_any_buy and coalesce(t.purchases, 0) > 0))
                else not (coalesce(t.paid, 0) > 0 or (v_any_buy and coalesce(t.purchases, 0) > 0)) end
       and (coalesce(cardinality(p_tags), 0) = 0 or l.tags && p_tags)
  ), f as (
    select * from base b
     where (v_q is null
            or lower(coalesce(b.first_name, '') || ' ' || coalesce(b.last_name, '') || ' ' || coalesce(b.phone, '') || ' ' || coalesce(b.email, '') || ' ' || coalesce(b.city, '')) like '%' || v_q || '%'
            or (v_digits is not null and length(v_digits) >= 4 and regexp_replace(b.phone, '\D', '', 'g') like '%' || v_digits || '%')
            or (length(v_q) >= 6 and lower(b.extra->>'tagmango_id') like '%' || v_q || '%'))
       and (p_source is null or b.source_id = p_source)
       and (coalesce(cardinality(p_sources), 0) = 0 or b.source_id = any (p_sources))
       and (p_owner is null or b.owner_id = p_owner)
       and (coalesce(cardinality(p_owners), 0) = 0 or b.owner_id = any (p_owners))
       and (p_temp is null or (p_temp = 'none' and b.temperature is null) or b.temperature = p_temp)
       and (p_level is null or coalesce(b.top_level, 0) = p_level)
       and (p_board is null
            or (p_board = 'not_interested' and b.temperature = 'not_interested')
            or (p_board = 'followups' and b.temperature is distinct from 'not_interested' and b.next_follow_up_at is not null)
            or (p_board = 'leads' and b.temperature is distinct from 'not_interested' and b.next_follow_up_at is null))
       and (coalesce(cardinality(p_temps), 0) = 0 or ('none' = any (p_temps) and b.temperature is null) or b.temperature = any (p_temps))
       and (p_from is null or (case when p_mode = 'students' then b.first_date else (b.created_at at time zone 'Asia/Kolkata')::date end) >= p_from)
       and (p_to is null or (case when p_mode = 'students' then b.first_date else (b.created_at at time zone 'Asia/Kolkata')::date end) <= p_to)
       and (p_course is null or exists (select 1 from public.purchases p where p.lead_id = b.id and p.product_id = p_course and p.status = 'active'))
       and (coalesce(cardinality(p_courses), 0) = 0 or exists (select 1 from public.purchases p where p.lead_id = b.id and p.product_id = any (p_courses) and p.status = 'active'))
  ), page as (
    select * from f
     order by
       case when p_sort = 'oldest' then f.created_at end asc,
       case when p_sort = 'name' then lower(f.first_name || ' ' || coalesce(f.last_name, '')) end asc,
       case when p_sort = 'last_purchase' then f.last_date end desc nulls last,
       case when p_sort = 'revenue' then f.paid end desc nulls last,
       case when p_sort = 'follow_up' then f.next_follow_up_at end asc nulls last,
       case when p_sort = 'since' then f.first_date end desc nulls last,
       case when p_sort = 'name_desc' then lower(f.first_name || ' ' || coalesce(f.last_name, '')) end desc,
       case when p_sort = 'last_purchase_asc' then f.last_date end asc nulls last,
       case when p_sort = 'revenue_asc' then f.paid end asc nulls last,
       case when p_sort = 'follow_up_desc' then f.next_follow_up_at end desc nulls last,
       case when p_sort = 'since_asc' then f.first_date end asc nulls last,
       case when p_sort = 'purchases' then f.purchases end desc nulls last,
       case when p_sort = 'purchases_asc' then f.purchases end asc nulls last,
       f.created_at desc, f.id
     offset greatest(coalesce(p_offset, 0), 0) limit v_lim
  )
  select jsonb_build_object(
    'total', (select count(*) from f),
    'rows', coalesce((select jsonb_agg(jsonb_build_object(
        'id', p.id, 'first_name', p.first_name, 'last_name', p.last_name, 'phone', p.phone, 'email', p.email, 'city', p.city,
        'source_id', p.source_id, 'owner_id', p.owner_id, 'temperature', p.temperature, 'tags', p.tags, 'created_at', p.created_at,
        'next_follow_up_at', p.next_follow_up_at, 'funnel_id', p.funnel_id, 'stage_id', p.stage_id, 'bill_company', p.bill_company,
        'purchases', coalesce(p.purchases, 0), 'billed', coalesce(p.billed, 0), 'paid', coalesce(p.paid, 0),
        'first_date', p.first_date, 'last_date', p.last_date, 'last_course', p.last_course, 'first_at', p.first_at, 'last_at', p.last_at)) from page p), '[]'::jsonb),
    'stats', (select jsonb_build_object(
        'total', count(*),
        'new_week', count(*) filter (where f.created_at >= now() - interval '7 days'),
        'new_students_week', count(*) filter (where f.first_date >= (now() at time zone 'Asia/Kolkata')::date - 6),
        'due', count(*) filter (where f.next_follow_up_at < v_end_today),
        'overdue', count(*) filter (where f.next_follow_up_at < now()),
        'purchases', coalesce(sum(f.purchases), 0),
        'billed', coalesce(sum(f.billed), 0),
        'paid', coalesce(sum(f.paid), 0),
        'hot', count(*) filter (where f.temperature = 'hot'),
        'warm', count(*) filter (where f.temperature = 'warm'),
        'cold', count(*) filter (where f.temperature = 'cold')) from f)
  ) into res;
  return res;
end $function$;
grant execute on function public.leads_page_tagged(uuid,text,text,uuid,uuid,text,date,date,uuid,text,integer,integer,uuid,uuid,boolean,uuid[],uuid[],text[],uuid[],text,integer,text[]) to authenticated;

create or replace function public.lead_tag_options(p_tenant uuid)
returns table (tag text, n bigint)
language plpgsql stable security definer set search_path to '' as $$
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  return query
  select t, count(*) from public.leads l, unnest(l.tags) t
   where l.tenant_id = p_tenant and not l.is_archived and coalesce(cardinality(l.tags), 0) > 0
   group by t order by count(*) desc, t;
end $$;
grant execute on function public.lead_tag_options(uuid) to authenticated;
