-- Zoho CRM connection (System Connections → Zoho CRM), for moving a workspace off Zoho.
-- Step 1: every record of the Zoho CRM modules is copied as it is into zoho_records (a mirror), then kept up to date
-- every 15 minutes (changed records only). Step 2 (mapping into leads, customers, products, purchases, invoices,
-- follow-ups and the team) reads from this mirror.

-- 'zoho' joins the connection kinds
alter table public.integrations drop constraint if exists integrations_provider_check;
alter table public.integrations add constraint integrations_provider_check check (provider = any (array['whatsapp', 'callyzer', 'zoom', 'voice_call', 'perisclaw', 'facebook_ads', 'razorpay', 'google_ads', 'gemini', 'hellorix', 'claude', 'tagmango', 'flexifunnels', 'google_drive', 'social_tracker', 'email', 'zoho']));

create table if not exists public.zoho_records (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  integration_id uuid not null references public.integrations(id) on delete cascade,
  module text not null,                 -- Zoho API name: Leads, Contacts, Deals, Products, Invoices, Tasks, Calls, Notes, Users …
  zoho_id text not null,
  data jsonb not null,                  -- the record as Zoho sends it
  modified_at timestamptz,              -- Zoho's Modified_Time
  fetched_at timestamptz not null default now(),
  -- mapping into BizDock (step 2)
  local_table text,
  local_id uuid,
  mapped_at timestamptz,
  map_error text,
  unique (integration_id, module, zoho_id)
);
create index if not exists zoho_records_module_idx on public.zoho_records (tenant_id, module, modified_at desc);
create index if not exists zoho_records_unmapped_idx on public.zoho_records (integration_id, module) where mapped_at is null;
alter table public.zoho_records enable row level security;
drop policy if exists "zoho_records: read" on public.zoho_records;
create policy "zoho_records: read" on public.zoho_records for select
  using (private.has_permission(tenant_id, 'settings', 'edit'));

-- where each module's copy has got to (the server walks every module in turn)
create table if not exists public.zoho_sync_state (
  integration_id uuid not null references public.integrations(id) on delete cascade,
  module text not null,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  label text,                           -- the module's name in their Zoho (e.g. "Purchases" for a renamed module)
  api_supported boolean not null default true,
  page_token text,                      -- next page of the first full copy
  full_done boolean not null default false,
  since timestamptz,                    -- after the full copy: records changed after this
  total int not null default 0,
  last_run timestamptz,
  last_error text,
  primary key (integration_id, module)
);
alter table public.zoho_sync_state enable row level security;
drop policy if exists "zoho_sync_state: read" on public.zoho_sync_state;
create policy "zoho_sync_state: read" on public.zoho_sync_state for select
  using (private.has_permission(tenant_id, 'settings', 'edit'));

-- the server's call for one connection (right after connecting, and every 15 minutes)
create or replace function public.zoho_kick_account(p_id uuid)
returns void language sql security definer set search_path to ''
as $$
  select net.http_post(
    url := 'https://tnnjudehqalkgglzkfik.supabase.co/functions/v1/zoho',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', public.workflow_cron_secret()),
    body := jsonb_build_object('action', 'cron', 'id', p_id),
    timeout_milliseconds := 58000);
$$;
revoke execute on function public.zoho_kick_account(uuid) from public, anon, authenticated;
grant execute on function public.zoho_kick_account(uuid) to service_role;

create or replace function private.kick_zoho()
returns void language sql security definer set search_path to ''
as $$
  select public.zoho_kick_account(i.id)
    from public.integrations i
   where i.provider = 'zoho' and i.is_enabled and coalesce(i.config->>'refresh_token', '') <> '';
$$;

-- every minute while a first full copy is still going, else every 15 minutes
do $$
begin
  perform cron.unschedule('zoho-sync') where exists (select 1 from cron.job where jobname = 'zoho-sync');
  perform cron.schedule('zoho-sync', '* * * * *', $c$
    select private.kick_zoho()
     where exists (select 1 from public.integrations i where i.provider = 'zoho' and i.is_enabled and coalesce(i.config->>'refresh_token', '') <> '')
       and (extract(minute from now())::int % 15 = 0
            or exists (select 1 from public.zoho_sync_state s where not s.full_done and s.api_supported)
            or exists (select 1 from public.integrations i where i.provider = 'zoho' and i.is_enabled and coalesce(i.config->>'refresh_token', '') <> ''
                        and not exists (select 1 from public.zoho_sync_state s where s.integration_id = i.id)))
  $c$);
end $$;
