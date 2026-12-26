-- QR scan by a logged-in team member who can change QR links: a QR with no link asks them for one right on the scan page.
-- Returns the QR's id and type only to such a member (null for everyone else).
create or replace function public.qr_staff_info(p_tenant uuid, p_qr text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when private.has_permission(p_tenant, 'qr_codes', 'edit') then (
    select jsonb_build_object('id', q.id, 'qr_id', q.qr_id, 'qr_type', q.qr_type, 'label', q.label,
                              'default_minutes', coalesce((select s.default_minutes from public.qr_settings s where s.tenant_id = p_tenant), 60))
      from public.qr_codes q where q.tenant_id = p_tenant and q.qr_id = upper(btrim(p_qr)) and q.archived_at is null) end
$$;
revoke all on function public.qr_staff_info(uuid, text) from public, anon;
grant execute on function public.qr_staff_info(uuid, text) to authenticated;
