-- Admin → System Connections (Zoom, Google, Meta): a "Copy" button on a saved key reads its full value back, for
-- BizDock admins (platform owners) only. Each read is logged (who, which key, when).
create table if not exists public.platform_secret_reads (
  id bigint generated always as identity primary key,
  key text not null,
  read_by uuid,
  read_at timestamptz not null default now()
);
alter table public.platform_secret_reads enable row level security;
drop policy if exists "platform_secret_reads: admins read" on public.platform_secret_reads;
create policy "platform_secret_reads: admins read" on public.platform_secret_reads for select using (private.is_platform_owner());

create or replace function public.admin_reveal_platform_secret(p_key text)
returns text
language plpgsql
security definer
set search_path to ''
as $$
declare
  v text;
begin
  if not private.is_platform_owner() then raise exception 'Only BizDock admins can do this.'; end if;
  if p_key not in ('ZOOM_OAUTH_CLIENT_ID', 'ZOOM_OAUTH_CLIENT_SECRET', 'ZOOM_WEBHOOK_SECRET',
                   'GOOGLE_OAUTH_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_SECRET', 'GOOGLE_ADS_DEVELOPER_TOKEN',
                   'YOUTUBE_API_KEY', 'META_SOCIAL_APP_ID', 'META_SOCIAL_APP_SECRET', 'META_SOCIAL_CONFIG_ID') then
    raise exception 'Unknown key';
  end if;
  select s.value into v from public.platform_secrets s where s.key = p_key;
  if v is null then raise exception 'Not saved yet.'; end if;
  insert into public.platform_secret_reads (key, read_by) values (p_key, auth.uid());
  return v;
end $$;

revoke all on function public.admin_reveal_platform_secret(text) from public, anon;
grant execute on function public.admin_reveal_platform_secret(text) to authenticated;
