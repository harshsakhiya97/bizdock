-- Social Media Tracker, the BizDock way (14 Dec 2026):
-- 1. BizDock's own app keys are saved once in admin.bizdock.in → System Connections (public.platform_secrets, as the
--    Zoom and Google apps): the Meta app for social (META_SOCIAL_APP_ID / _APP_SECRET / _CONFIG_ID) and YOUTUBE_API_KEY
--    are added to its two functions at the end of this file; YouTube sign-in uses the Google app's OAuth client.
--    (public.platform_keys and its two functions below were made first and are not used: kept, nothing is removed.)
-- 2. Instagram accounts linked to a connected Facebook page are read with that page's token: the page row remembers
--    the Instagram username.
-- 3. Access per platform: social_media.overview / youtube / instagram / facebook / threads / linkedin / x / telegram /
--    whatsapp (Access Control → Social Media Tracker). Whoever had social_media.view gets all of them.
-- Only adds: nothing is removed or renamed.

create table if not exists public.platform_keys (
  key text primary key,
  value text not null default '',
  updated_at timestamptz not null default now(),
  updated_by uuid
);
alter table public.platform_keys enable row level security;
revoke all on public.platform_keys from anon, authenticated;

-- the keys admin.bizdock.in can set (secret ones show masked)
create or replace function private.platform_key_names() returns text[]
language sql immutable set search_path = '' as $$
  select array['meta_app_id','meta_app_secret','meta_social_config_id','google_client_id','google_client_secret','youtube_api_key']
$$;
create or replace function private.platform_secret_names() returns text[]
language sql immutable set search_path = '' as $$
  select array['meta_app_secret','google_client_secret','youtube_api_key']
$$;

create or replace function public.platform_keys_list()
returns table (key text, is_set boolean, shown text, updated_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.is_platform_owner() then raise exception 'Not allowed'; end if;
  return query
    select n.k, coalesce(length(p.value) > 0, false),
           case when p.value is null or p.value = '' then ''
                when n.k = any(private.platform_secret_names()) then '••••••' || right(p.value, 4)
                else p.value end,
           p.updated_at
      from unnest(private.platform_key_names()) with ordinality as n(k, o)
      left join public.platform_keys p on p.key = n.k
     order by n.o;
end $$;

create or replace function public.platform_key_set(p_key text, p_value text)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_platform_owner() then raise exception 'Not allowed'; end if;
  if not (p_key = any(private.platform_key_names())) then raise exception 'Unknown key'; end if;
  insert into public.platform_keys (key, value, updated_at, updated_by)
  values (p_key, trim(coalesce(p_value, '')), now(), (select auth.uid()))
  on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by;
end $$;

revoke all on function public.platform_keys_list() from public, anon;
revoke all on function public.platform_key_set(text, text) from public, anon;
grant execute on function public.platform_keys_list() to authenticated;
grant execute on function public.platform_key_set(text, text) to authenticated;

-- Instagram linked to a connected Facebook page
alter table public.social_fb_pages add column if not exists ig_username text;

-- Access: any Social Media Tracker tick lets a member use the tracker
create or replace function private.social_can(p_tenant uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.is_member(p_tenant) and exists (
    select 1 from unnest(array['view','overview','youtube','instagram','facebook','threads','linkedin','x','telegram','whatsapp']) a
     where private.has_permission(p_tenant, 'social_media', a)
  )
$$;

-- whoever could see Social media gets every platform
update public.roles
   set permissions = permissions || jsonb_build_object('social_media', (permissions -> 'social_media') || jsonb_build_object(
         'overview', true, 'youtube', true, 'instagram', true, 'facebook', true, 'threads', true,
         'linkedin', true, 'x', true, 'telegram', true, 'whatsapp', true))
 where coalesce((permissions -> 'social_media' ->> 'view')::boolean, false)
   and not (permissions -> 'social_media') ? 'overview';

update public.tenant_members
   set permissions = permissions || jsonb_build_object('social_media', (permissions -> 'social_media') || jsonb_build_object(
         'overview', true, 'youtube', true, 'instagram', true, 'facebook', true, 'threads', true,
         'linkedin', true, 'x', true, 'telegram', true, 'whatsapp', true))
 where permissions is not null
   and coalesce((permissions -> 'social_media' ->> 'view')::boolean, false)
   and not (permissions -> 'social_media') ? 'overview';

-- Overview data: the Instagram username of each connected page (Social Media Tracker → Instagram → Accounts)
do $$
declare d text := pg_get_functiondef('public.social_overview(uuid)'::regprocedure);
begin
  if position('ig_username' in d) = 0 then
    execute replace(d, '''connected_by'', f.connected_by,', '''connected_by'', f.connected_by, ''ig_username'', f.ig_username,');
  end if;
end $$;

-- the tracker's pages in the side menu (workspaces that have the tracker)
update public.tenants
   set extra_pages = extra_pages || array(
         select p from unnest(array['/social/youtube','/social/instagram','/social/facebook','/social/threads','/social/linkedin','/social/x','/social/telegram','/social/whatsapp']) p
          where not (p = any(extra_pages)))
 where '/social' = any(coalesce(extra_pages, '{}'));

-- admin.bizdock.in → System Connections: the Meta app (social) and the YouTube API key join the Zoom / Google app keys
create or replace function public.admin_platform_secrets()
 returns table(key text, is_set boolean, preview text, updated_at timestamp with time zone)
 language sql stable security definer set search_path to ''
as $function$
  select k.key,
    s.value is not null,
    case when s.value is null then null
         when k.key in ('ZOOM_OAUTH_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_ID', 'META_SOCIAL_APP_ID', 'META_SOCIAL_CONFIG_ID') then s.value
         else '••••' || right(s.value, 4) end,
    s.updated_at
  from (values ('ZOOM_OAUTH_CLIENT_ID'), ('ZOOM_OAUTH_CLIENT_SECRET'), ('ZOOM_WEBHOOK_SECRET'),
               ('GOOGLE_OAUTH_CLIENT_ID'), ('GOOGLE_OAUTH_CLIENT_SECRET'), ('GOOGLE_ADS_DEVELOPER_TOKEN'),
               ('YOUTUBE_API_KEY'), ('META_SOCIAL_APP_ID'), ('META_SOCIAL_APP_SECRET'), ('META_SOCIAL_CONFIG_ID')) k(key)
  left join public.platform_secrets s on s.key = k.key
  where private.is_platform_owner();
$function$;

create or replace function public.admin_set_platform_secret(p_key text, p_value text)
 returns void
 language plpgsql security definer set search_path to ''
as $function$
begin
  if not private.is_platform_owner() then raise exception 'Only BizDock admins can do this.'; end if;
  if p_key not in ('ZOOM_OAUTH_CLIENT_ID', 'ZOOM_OAUTH_CLIENT_SECRET', 'ZOOM_WEBHOOK_SECRET',
                   'GOOGLE_OAUTH_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_SECRET', 'GOOGLE_ADS_DEVELOPER_TOKEN',
                   'YOUTUBE_API_KEY', 'META_SOCIAL_APP_ID', 'META_SOCIAL_APP_SECRET', 'META_SOCIAL_CONFIG_ID') then
    raise exception 'Unknown key';
  end if;
  if coalesce(trim(p_value), '') = '' then return; end if;
  insert into public.platform_secrets (key, value, updated_by, updated_at)
  values (p_key, trim(p_value), auth.uid(), now())
  on conflict (key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = now();
end $function$;

-- platform_secrets only takes known key names: the Meta app (social) and the YouTube API key join the list
alter table public.platform_secrets drop constraint platform_secrets_key_check;
alter table public.platform_secrets add constraint platform_secrets_key_check check (key = any (array[
  'ZOOM_OAUTH_CLIENT_ID','ZOOM_OAUTH_CLIENT_SECRET','ZOOM_WEBHOOK_SECRET',
  'GOOGLE_OAUTH_CLIENT_ID','GOOGLE_OAUTH_CLIENT_SECRET','GOOGLE_ADS_DEVELOPER_TOKEN',
  'YOUTUBE_API_KEY','META_SOCIAL_APP_ID','META_SOCIAL_APP_SECRET','META_SOCIAL_CONFIG_ID']));
