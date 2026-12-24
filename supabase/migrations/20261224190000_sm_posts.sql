-- Social media Post Calendar: the social media team's plan of posts per account (channel) and platform,
-- with its status. A post still Scheduled after its time shows as Missed in the app.
create table if not exists public.sm_posts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  channel text not null,            -- the account / page: Dr AK, RBC, Dr Aadhyaa, AKP …
  platform text not null,           -- YouTube, Instagram, Facebook, LinkedIn, X, Threads, WhatsApp, Telegram, Instagram Community, YouTube Community
  content_type text not null default 'Static Post',
  title text,
  post_on date not null,
  post_time time,                   -- null = no time given (missed only after the day)
  status text not null default 'scheduled' check (status in ('scheduled', 'published', 'missed', 'content_na')),
  remark text,
  source text,                      -- 'sheet' for the rows brought in from the client's Post Tracker sheet
  created_by uuid references public.tenant_members(id) on delete set null,
  updated_by uuid references public.tenant_members(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists sm_posts_tenant_day on public.sm_posts (tenant_id, post_on);

alter table public.sm_posts enable row level security;
drop policy if exists "sm_posts: read" on public.sm_posts;
create policy "sm_posts: read" on public.sm_posts for select to authenticated
  using (private.is_member(tenant_id) and (private.has_permission(tenant_id, 'social_posts', 'view') or private.has_permission(tenant_id, 'social_posts', 'edit')));
drop policy if exists "sm_posts: add" on public.sm_posts;
create policy "sm_posts: add" on public.sm_posts for insert to authenticated
  with check (private.is_member(tenant_id) and private.has_permission(tenant_id, 'social_posts', 'edit'));
drop policy if exists "sm_posts: change" on public.sm_posts;
create policy "sm_posts: change" on public.sm_posts for update to authenticated
  using (private.is_member(tenant_id) and private.has_permission(tenant_id, 'social_posts', 'edit'))
  with check (private.is_member(tenant_id) and private.has_permission(tenant_id, 'social_posts', 'edit'));
drop policy if exists "sm_posts: delete" on public.sm_posts;
create policy "sm_posts: delete" on public.sm_posts for delete to authenticated
  using (private.is_member(tenant_id) and private.has_permission(tenant_id, 'social_posts', 'edit'));
grant select, insert, update, delete on public.sm_posts to authenticated;

create or replace function private.sm_posts_stamp()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  new.updated_by := private.my_member_id(new.tenant_id);
  if tg_op = 'INSERT' then new.created_by := coalesce(new.created_by, new.updated_by); end if;
  return new;
end $$;
drop trigger if exists sm_posts_stamp on public.sm_posts;
create trigger sm_posts_stamp before insert or update on public.sm_posts for each row execute function private.sm_posts_stamp();

-- Amiett: the page in the menu
update public.tenants set extra_pages = array_append(coalesce(extra_pages, '{}'), '/social-posts')
 where id = 'a9bcb05d-64c1-4037-8812-e659303ae35e' and not ('/social-posts' = any(coalesce(extra_pages, '{}')));
