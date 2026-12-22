-- Registrations per webinar date, counted in the database (for the calendar's "X registered").
-- The calendar used to download every registration row through the row-by-row access check;
-- with thousands of rows a page passed the 8 s limit and every webinar showed 0.
-- Here the access check runs once per date, not once per row. Add-only.
create or replace function public.webinar_reg_counts(p_tenant uuid)
returns table (event_id uuid, n integer)
language plpgsql stable security definer
set search_path to ''
as $$
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  -- materialized: count first, then check access once per date (else the check is pushed down to every row)
  return query
    with c as materialized (
      select r.event_id, count(*)::integer as n
      from public.webinar_registrations r
      where r.tenant_id = p_tenant
      group by r.event_id
    )
    select c.event_id, c.n from c where private.can_see_event(c.event_id);
end;
$$;

revoke all on function public.webinar_reg_counts(uuid) from public, anon;
grant execute on function public.webinar_reg_counts(uuid) to authenticated;
