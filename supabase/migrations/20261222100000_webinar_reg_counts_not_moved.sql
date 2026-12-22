-- calendar counts: a registration moved to another session counts on its new one only
CREATE OR REPLACE FUNCTION public.webinar_reg_counts(p_tenant uuid)
 RETURNS TABLE(event_id uuid, n integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  -- materialized: count first, then check access once per date (else the check is pushed down to every row)
  return query
    with c as materialized (
      select r.event_id, count(*)::integer as n
      from public.webinar_registrations r
      where r.tenant_id = p_tenant and r.moved_to_event is null
      group by r.event_id
    )
    select c.event_id, c.n from c where private.can_see_event(c.event_id);
end;
$function$;
