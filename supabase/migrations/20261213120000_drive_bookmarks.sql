-- Drive → Bookmarks bar: a name and a Drive location (which connected Drive, view, folder) saved by each person for themselves.
create table if not exists public.drive_bookmarks (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  user_id uuid not null default auth.uid(),
  drive_id text,
  view text not null default 'my',
  folder_id text,
  name text not null,
  path text,
  position integer not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists drive_bookmarks_owner on public.drive_bookmarks (tenant_id, user_id, position);
alter table public.drive_bookmarks enable row level security;
drop policy if exists "drive_bookmarks: own" on public.drive_bookmarks;
create policy "drive_bookmarks: own" on public.drive_bookmarks for all to authenticated
  using (user_id = auth.uid() and private.is_member(tenant_id))
  with check (user_id = auth.uid() and private.is_member(tenant_id));
grant select, insert, update, delete on public.drive_bookmarks to authenticated;
