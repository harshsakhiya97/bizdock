-- BizDock's own app keys, pasted in the admin (System Connections → Zoom app): Zoom app Client ID / Client Secret and the
-- event Secret Token. The edge functions read them here first, else their edge function secret of the same name.
-- No policies on the table: only the service role (edge functions) reads values. Platform owners save them and see
-- only whether each is set (+ last 4) through the functions below. New table / functions only.
create table public.platform_secrets (
  key text primary key check (key in ('ZOOM_OAUTH_CLIENT_ID', 'ZOOM_OAUTH_CLIENT_SECRET', 'ZOOM_WEBHOOK_SECRET')),
  value text not null,
  updated_by uuid references auth.users (id) on delete set null,
  updated_at timestamptz not null default now()
);
alter table public.platform_secrets enable row level security;

-- what's saved (never the values; the Client ID isn't secret, so it's shown whole)
create or replace function public.admin_platform_secrets()
returns table (key text, is_set boolean, preview text, updated_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select k.key,
    s.value is not null,
    case when s.value is null then null
         when k.key = 'ZOOM_OAUTH_CLIENT_ID' then s.value
         else '••••' || right(s.value, 4) end,
    s.updated_at
  from (values ('ZOOM_OAUTH_CLIENT_ID'), ('ZOOM_OAUTH_CLIENT_SECRET'), ('ZOOM_WEBHOOK_SECRET')) k(key)
  left join public.platform_secrets s on s.key = k.key
  where private.is_platform_owner();
$$;
grant execute on function public.admin_platform_secrets() to authenticated;

-- save one (an empty value keeps what's saved)
create or replace function public.admin_set_platform_secret(p_key text, p_value text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_platform_owner() then raise exception 'Only BizDock admins can do this.'; end if;
  if p_key not in ('ZOOM_OAUTH_CLIENT_ID', 'ZOOM_OAUTH_CLIENT_SECRET', 'ZOOM_WEBHOOK_SECRET') then raise exception 'Unknown key'; end if;
  if coalesce(trim(p_value), '') = '' then return; end if;
  insert into public.platform_secrets (key, value, updated_by, updated_at)
  values (p_key, trim(p_value), auth.uid(), now())
  on conflict (key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = now();
end $$;
grant execute on function public.admin_set_platform_secret(text, text) to authenticated;

-- clients' Zoom accounts connected with BizDock's Zoom app (admin → Zoom app → View)
create or replace function public.admin_zoom_connections()
returns table (tenant_name text, zoom_email text, status text, last_error text, connected_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select coalesce(t.app_name, t.name), i.config->>'zoom_email', i.status, i.last_error, i.connected_at
  from public.integrations i
  join public.tenants t on t.id = i.tenant_id
  where private.is_platform_owner() and i.provider = 'zoom' and i.config->>'auth' = 'oauth'
  order by coalesce(t.app_name, t.name), i.connected_at;
$$;
grant execute on function public.admin_zoom_connections() to authenticated;
