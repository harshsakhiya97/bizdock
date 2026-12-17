-- Amiett: for now every role sees the Reports section (module mgmt_reports, view). Untick it per role in Access Control later.
-- Only adds the key where a role has no setting for it yet, so a role already changed in Access Control keeps its choice.
update public.roles set permissions = coalesce(permissions, '{}'::jsonb) || jsonb_build_object('mgmt_reports', jsonb_build_object('view', true))
 where tenant_id = 'a9bcb05d-64c1-4037-8812-e659303ae35e' and not (coalesce(permissions, '{}'::jsonb) ? 'mgmt_reports');
