-- Google Ads "Connect Google Ads": a popup to Google's own login and consent (BizDock's Google app, OAuth), instead of
-- each workspace making a Cloud project and pasting a refresh token. The connection is the workspace's google_ads row in
-- integrations (config.auth = 'oauth'); its Google login lives in google_oauth_tokens, which only the server reads.
-- BizDock's Google app keys are pasted in the admin (System Connections → Google Ads app) into platform_secrets.
-- Add-only: new tables / column / functions; platform_secrets accepts three more key names.

-- BizDock's Google app keys
alter table public.platform_secrets drop constraint if exists platform_secrets_key_check;
alter table public.platform_secrets add constraint platform_secrets_key_check check (key in (
  'ZOOM_OAUTH_CLIENT_ID', 'ZOOM_OAUTH_CLIENT_SECRET', 'ZOOM_WEBHOOK_SECRET',
  'GOOGLE_OAUTH_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_SECRET', 'GOOGLE_ADS_DEVELOPER_TOKEN'));

create or replace function public.admin_platform_secrets()
returns table (key text, is_set boolean, preview text, updated_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select k.key,
    s.value is not null,
    case when s.value is null then null
         when k.key in ('ZOOM_OAUTH_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_ID') then s.value
         else '••••' || right(s.value, 4) end,
    s.updated_at
  from (values ('ZOOM_OAUTH_CLIENT_ID'), ('ZOOM_OAUTH_CLIENT_SECRET'), ('ZOOM_WEBHOOK_SECRET'),
               ('GOOGLE_OAUTH_CLIENT_ID'), ('GOOGLE_OAUTH_CLIENT_SECRET'), ('GOOGLE_ADS_DEVELOPER_TOKEN')) k(key)
  left join public.platform_secrets s on s.key = k.key
  where private.is_platform_owner();
$$;
grant execute on function public.admin_platform_secrets() to authenticated;

create or replace function public.admin_set_platform_secret(p_key text, p_value text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_platform_owner() then raise exception 'Only BizDock admins can do this.'; end if;
  if p_key not in ('ZOOM_OAUTH_CLIENT_ID', 'ZOOM_OAUTH_CLIENT_SECRET', 'ZOOM_WEBHOOK_SECRET',
                   'GOOGLE_OAUTH_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_SECRET', 'GOOGLE_ADS_DEVELOPER_TOKEN') then
    raise exception 'Unknown key';
  end if;
  if coalesce(trim(p_value), '') = '' then return; end if;
  insert into public.platform_secrets (key, value, updated_by, updated_at)
  values (p_key, trim(p_value), auth.uid(), now())
  on conflict (key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = now();
end $$;
grant execute on function public.admin_set_platform_secret(text, text) to authenticated;

-- one try to connect: made when the popup opens; Google's return lists the ad accounts the login sees (result.accounts),
-- the person ticks which to bring in (google-oauth 'finish'). refresh_token waits here until then (server only).
create table if not exists public.google_oauth_states (
  id text primary key,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  member_id uuid references public.tenant_members(id) on delete set null,
  user_id uuid not null,
  result jsonb,
  refresh_token text,
  google_email text,
  created_at timestamptz not null default now(),
  used_at timestamptz
);
alter table public.google_oauth_states enable row level security;

-- the connection's Google login (the key that renews it)
create table if not exists public.google_oauth_tokens (
  integration_id uuid primary key references public.integrations(id) on delete cascade,
  refresh_token text not null,
  google_email text,
  updated_at timestamptz not null default now()
);
alter table public.google_oauth_tokens enable row level security;
revoke all on public.google_oauth_states, public.google_oauth_tokens from anon, authenticated;

-- an ad account reached through a manager account: which manager to log in through
alter table public.google_ad_accounts add column if not exists login_customer_id text;

-- the app asks how its try went (only the person who started it); never the login itself
create or replace function public.google_oauth_result(p_state text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select s.result from public.google_oauth_states s where s.id = p_state and s.user_id = auth.uid()
$$;
revoke all on function public.google_oauth_result(text) from public, anon;
grant execute on function public.google_oauth_result(text) to authenticated;

-- clients' Google Ads connected with BizDock's Google app (admin → Google Ads app → View)
create or replace function public.admin_google_connections()
returns table (tenant_name text, google_email text, accounts integer, status text, last_error text, connected_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select coalesce(t.app_name, t.name), i.config->>'google_email',
    (select count(*)::int from public.google_ad_accounts a where a.integration_id = i.id and a.is_enabled and not a.is_manager),
    i.status, i.last_error, i.connected_at
  from public.integrations i
  join public.tenants t on t.id = i.tenant_id
  where private.is_platform_owner() and i.provider = 'google_ads' and i.config->>'auth' = 'oauth'
  order by coalesce(t.app_name, t.name), i.connected_at;
$$;
grant execute on function public.admin_google_connections() to authenticated;
