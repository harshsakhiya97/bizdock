-- WhatsApp templates page: each template's own sample image / video / PDF (as approved), copied into our public
-- bucket wa-media (from WATI's "mediaFromPC" via the wa-media-import function), so its card can show it on every
-- account where a template of that name exists (HelloRix doesn't give its sample). Additive only; read for members.
create table if not exists public.wa_template_samples (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id),
  template text not null,
  media_url text not null,
  source text not null default 'wati',
  created_at timestamptz not null default now(),
  unique (tenant_id, template)
);
alter table public.wa_template_samples enable row level security;
drop policy if exists wa_template_samples_read on public.wa_template_samples;
create policy wa_template_samples_read on public.wa_template_samples for select to authenticated
  using (private.is_member(tenant_id) or private.is_platform_owner());
