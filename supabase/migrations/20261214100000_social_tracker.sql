-- Social media tracker (Reports → Social media), ported from AI EMP's "Tara" (14 Dec 2026).
-- Reads the public numbers of social accounts once a day (after 7 AM IST): one row per account per day, plus recent posts.
-- Instagram (Meta Business Discovery, then Apify), YouTube (Data API; exact subscribers after Connect YouTube), X / LinkedIn /
-- Threads (Apify, every N days), Facebook page (connected page token, else public page, else Apify), Telegram (public page),
-- WhatsApp channel (public page), and 'manual' accounts whose numbers the team types in.
-- Keys: System Connections → "Social media tracker" (integrations provider 'social_tracker').
-- Only for workspaces with the 'social-tracker' flag (tenants.extra_pages); new tables only, nothing else changes.
-- The edge function 'social-tracker' does every write (service role); the app reads through row security.

create table if not exists public.social_accounts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id),
  platform text not null check (platform in ('instagram','youtube','x','linkedin','linkedin_company','facebook','telegram','whatsapp','threads','manual')),
  handle text not null,
  url text,
  label text,
  mine boolean not null default true,
  main boolean not null default false,
  grp text,
  status text not null default 'new',
  error text,
  queued_at timestamptz,
  synced_at timestamptz,
  profile jsonb not null default '{}'::jsonb,
  source text,
  archived_at timestamptz,
  created_by uuid,
  created_at timestamptz not null default now()
);
create unique index if not exists social_accounts_handle on public.social_accounts (tenant_id, platform, lower(ltrim(handle, '@'))) where archived_at is null;
create index if not exists social_accounts_tenant on public.social_accounts (tenant_id);

create table if not exists public.social_snaps (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id),
  account_id uuid not null references public.social_accounts(id),
  day date not null,
  followers bigint, following bigint, posts bigint, views bigint,
  avg_views bigint, avg_likes bigint, avg_comments bigint, eng_rate numeric, posts_7d int,
  extra jsonb,
  manual boolean not null default false,
  created_at timestamptz not null default now(),
  unique (account_id, day)
);
create index if not exists social_snaps_tenant_day on public.social_snaps (tenant_id, day);

create table if not exists public.social_posts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id),
  account_id uuid not null references public.social_accounts(id),
  post_key text not null,
  url text, text text, posted_at timestamptz,
  views bigint, likes bigint, comments bigint, shares bigint, first_views bigint,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (account_id, post_key)
);
create index if not exists social_posts_tenant on public.social_posts (tenant_id, posted_at);

-- Connect YouTube / Connect Facebook: the login's token sits in social_secrets (service role only); only its id here
create table if not exists public.social_yt_channels (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id),
  channel_id text not null, title text, handle text, pic text,
  secret_id uuid, status text not null default 'active',
  created_at timestamptz not null default now(),
  unique (tenant_id, channel_id)
);
create table if not exists public.social_fb_pages (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id),
  page_id text not null, name text, username text, pic text,
  secret_id uuid, connected_by text, ig_id text, status text not null default 'active',
  created_at timestamptz not null default now(),
  unique (tenant_id, page_id)
);
-- share links: a client opens <app>/connect/<token> (no login) and connects their own YouTube / Facebook
create table if not exists public.social_links (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id),
  token text not null unique,
  grp text, note text, created_by uuid,
  expires_at timestamptz not null,
  uses int not null default 0, last_used_at timestamptz,
  revoked boolean not null default false,
  created_at timestamptz not null default now()
);
create table if not exists public.social_secrets (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id),
  kind text not null,
  value text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists public.social_oauth_states (
  state text primary key,
  tenant_id uuid not null references public.tenants(id),
  kind text not null,
  member_id uuid,
  link_id uuid,
  return_to text not null,
  created_at timestamptz not null default now()
);

alter table public.social_accounts enable row level security;
alter table public.social_snaps enable row level security;
alter table public.social_posts enable row level security;
alter table public.social_yt_channels enable row level security;
alter table public.social_fb_pages enable row level security;
alter table public.social_links enable row level security;
alter table public.social_secrets enable row level security;      -- no policy: service role only
alter table public.social_oauth_states enable row level security; -- no policy: service role only

-- read: members of the workspace who can see Reports
create or replace function private.social_can(p_tenant uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.is_member(p_tenant) and private.has_permission(p_tenant, 'mgmt_reports', 'view')
$$;
create or replace function public.social_can(p_tenant uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(private.social_can(p_tenant), false)
$$;
grant execute on function public.social_can(uuid) to authenticated;

drop policy if exists read on public.social_accounts;
create policy read on public.social_accounts for select using (private.social_can(tenant_id));
drop policy if exists read on public.social_snaps;
create policy read on public.social_snaps for select using (private.social_can(tenant_id));
drop policy if exists read on public.social_posts;
create policy read on public.social_posts for select using (private.social_can(tenant_id));
drop policy if exists read on public.social_yt_channels;
create policy read on public.social_yt_channels for select using (private.social_can(tenant_id));
drop policy if exists read on public.social_fb_pages;
create policy read on public.social_fb_pages for select using (private.social_can(tenant_id));
drop policy if exists read on public.social_links;
create policy read on public.social_links for select using (private.social_can(tenant_id));

-- The page's data: every tracked account with its latest reading, the change over 1 / 7 / 30 days, a 30-day line,
-- uploads (latest post, posts in 3 / 7 days) and its month-end followers for the last 12 months.
create or replace function public.social_overview(p_tenant uuid)
returns jsonb language plpgsql stable security definer set search_path = '' set statement_timeout = '30s' as $$
declare res jsonb; today date := (now() at time zone 'Asia/Kolkata')::date;
begin
  if not private.social_can(p_tenant) then raise exception 'Not allowed'; end if;
  with a as (select * from public.social_accounts where tenant_id = p_tenant and archived_at is null),
  s as (select x.* from public.social_snaps x join a on a.id = x.account_id where x.day >= today - 400 and x.followers is not null),
  last as (select distinct on (s.account_id) s.* from s order by s.account_id, s.day desc),
  ago as (
    select a.id,
           (select s.followers from s where s.account_id = a.id and s.day <= today - 1 and s.day < l.day order by s.day desc limit 1) f1,
           (select s.followers from s where s.account_id = a.id and s.day <= today - 7 and s.day < l.day order by s.day desc limit 1) f7,
           (select s.followers from s where s.account_id = a.id and s.day <= today - 30 and s.day < l.day order by s.day desc limit 1) f30
      from a left join last l on l.account_id = a.id),
  up as (
    select p.account_id, max(p.posted_at) last_post,
           count(*) filter (where p.posted_at > now() - interval '3 days') n3,
           count(*) filter (where p.posted_at > now() - interval '7 days') n7
      from public.social_posts p join a on a.id = p.account_id where p.posted_at is not null group by p.account_id),
  months as (select generate_series(date_trunc('month', today) - interval '11 months', date_trunc('month', today), interval '1 month')::date m)
  select jsonb_build_object(
    'today', today,
    'accounts', coalesce((select jsonb_agg(jsonb_build_object(
        'id', a.id, 'platform', a.platform, 'handle', a.handle, 'url', a.url, 'label', a.label, 'mine', a.mine, 'main', a.main, 'grp', a.grp,
        'status', a.status, 'error', a.error, 'synced_at', a.synced_at, 'profile', a.profile, 'source', a.source, 'created_at', a.created_at,
        'last', case when l.account_id is null then null else jsonb_build_object('day', l.day, 'followers', l.followers, 'posts', l.posts, 'views', l.views,
                 'avg_views', l.avg_views, 'avg_likes', l.avg_likes, 'eng_rate', l.eng_rate, 'posts_7d', l.posts_7d, 'manual', l.manual, 'extra', l.extra) end,
        'd1', case when g.f1 is not null then l.followers - g.f1 end,
        'd7', case when g.f7 is not null then l.followers - g.f7 end,
        'd30', case when g.f30 is not null then l.followers - g.f30 end,
        'f1', g.f1, 'f7', g.f7, 'f30', g.f30,
        'spark', (select jsonb_agg(z.followers order by z.day) from (select s.day, s.followers from s where s.account_id = a.id order by s.day desc limit 30) z),
        'last_post_at', u.last_post, 'posts_3d', u.n3, 'posts_7d_seen', u.n7,
        'months', (select jsonb_agg(jsonb_build_object('m', to_char(mo.m, 'YYYY-MM'),
                     'f', (select s.followers from s where s.account_id = a.id and s.day < (mo.m + interval '1 month')::date order by s.day desc limit 1)) order by mo.m) from months mo)
      ) order by a.main desc, a.mine desc, a.platform, a.created_at)
      from a left join last l on l.account_id = a.id left join ago g on g.id = a.id left join up u on u.account_id = a.id), '[]'::jsonb),
    'yt', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'channel_id', c.channel_id, 'title', c.title, 'handle', c.handle, 'pic', c.pic, 'status', c.status, 'created_at', c.created_at) order by c.title)
      from public.social_yt_channels c where c.tenant_id = p_tenant and c.status = 'active'), '[]'::jsonb),
    'fb', coalesce((select jsonb_agg(jsonb_build_object('id', f.id, 'page_id', f.page_id, 'name', f.name, 'username', f.username, 'pic', f.pic, 'connected_by', f.connected_by, 'created_at', f.created_at) order by f.name)
      from public.social_fb_pages f where f.tenant_id = p_tenant and f.status = 'active'), '[]'::jsonb),
    'links', coalesce((select jsonb_agg(jsonb_build_object('id', k.id, 'token', k.token, 'grp', k.grp, 'note', k.note, 'expires_at', k.expires_at, 'uses', k.uses,
        'last_used_at', k.last_used_at, 'revoked', k.revoked, 'created_at', k.created_at) order by k.created_at desc)
      from (select * from public.social_links where tenant_id = p_tenant order by created_at desc limit 30) k), '[]'::jsonb)
  ) into res;
  return res;
end $$;
grant execute on function public.social_overview(uuid) to authenticated;

-- Calls the edge function (service), like the other functions' cron calls
create or replace function private.kick_social(p_body jsonb) returns bigint
language sql security definer set search_path = '' as $$
  select net.http_post(
    url := 'https://tnnjudehqalkgglzkfik.supabase.co/functions/v1/social-tracker',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', public.workflow_cron_secret()),
    body := p_body,
    timeout_milliseconds := 150000)
$$;

-- "Read now" / after adding or connecting: the edge function asks the database to send the call (service role only)
create or replace function public.social_kick(p_account uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.social_accounts set status = 'queued', queued_at = now() where id = p_account and archived_at is null and platform <> 'manual';
  if found then perform private.kick_social(jsonb_build_object('action', 'sync', 'id', p_account)); end if;
end $$;
revoke execute on function public.social_kick(uuid) from public, anon, authenticated;
grant execute on function public.social_kick(uuid) to service_role;

-- Every 5 minutes: after 7 AM IST, each account with no reading today is read (8 a tick, each in its own call).
-- Apify platforms (X, LinkedIn, Threads) only every N days (System Connections, default 2) to save Apify credit.
-- A reading stuck for 30 minutes is marked as a problem.
create or replace function private.social_tick() returns int
language plpgsql security definer set search_path = '' as $$
declare r record; n int := 0; today date := (now() at time zone 'Asia/Kolkata')::date;
begin
  update public.social_accounts set status = 'error', error = 'Took too long. Press Refresh.'
   where status in ('queued', 'running') and queued_at < now() - interval '30 minutes';
  if extract(hour from now() at time zone 'Asia/Kolkata') < 7 then return 0; end if;
  for r in
    select a.id, a.platform, a.tenant_id
      from public.social_accounts a
      join public.tenants t on t.id = a.tenant_id and 'social-tracker' = any (coalesce(t.extra_pages, '{}'))
      left join public.integrations i on i.tenant_id = a.tenant_id and i.provider = 'social_tracker' and i.is_enabled
     where a.archived_at is null and a.platform <> 'manual' and a.status not in ('queued', 'running')
       and (a.synced_at is null or a.synced_at < now() - interval '3 hours')
       and not exists (select 1 from public.social_snaps s where s.account_id = a.id and s.day = today)
       and (a.platform not in ('x', 'linkedin', 'linkedin_company', 'threads')
            or not exists (select 1 from public.social_snaps s where s.account_id = a.id
                            and s.day > today - greatest(1, least(7, coalesce(nullif(i.config ->> 'apify_every_days', '')::int, 2)))))
     order by a.synced_at nulls first, a.created_at
     limit 8
  loop
    update public.social_accounts set status = 'queued', queued_at = now() where id = r.id;
    perform private.kick_social(jsonb_build_object('action', 'sync', 'id', r.id));
    n := n + 1;
  end loop;
  return n;
end $$;

select cron.schedule('social-tracker', '*/5 * * * *', $$select private.social_tick()$$)
 where not exists (select 1 from cron.job where jobname = 'social-tracker');
