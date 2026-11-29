-- TagMango → BizDock import (the tagmango function sends a page of TagMango rows; server only).
-- Quiet (bizdock.quiet = 1): no AI summary per imported lead. Applied on the live project 29 Nov 2026.
-- Functions: private.tm_phone, private.tm_lead, private.tm_course, public.tagmango_import, private.kick_tagmango
-- (see the live definitions: select pg_get_functiondef('public.tagmango_import'::regproc);)
-- Indexes for the import's lookups:
create index if not exists leads_tenant_phone10 on public.leads (tenant_id, right(regexp_replace(phone, '\D', '', 'g'), 10));
create index if not exists leads_tenant_email_lower on public.leads (tenant_id, lower(email));
-- Every minute (the function runs the import, then a refresh every 15 minutes):
-- select cron.schedule('tagmango-sync', '* * * * *', 'select private.kick_tagmango() where exists (select 1 from public.integrations where provider = ''tagmango'' and is_enabled and coalesce(config->>''whitelabel_host'', '''') <> '''')');
-- 29 Nov: private.tm_lead also moves an existing TagMango person's created_at back to their earliest TagMango date
-- (the import reads newest first).
