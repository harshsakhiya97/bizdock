-- short-lived tokens for wa-media-push (copying templates' sample media from a signed-in HelloRix page). Service only.
create table if not exists public.wa_media_import_tokens (
  token text primary key,
  tenant_id uuid not null references public.tenants(id),
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
alter table public.wa_media_import_tokens enable row level security;
