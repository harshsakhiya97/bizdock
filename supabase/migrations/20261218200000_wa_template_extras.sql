-- What a WhatsApp account's template needs besides its text: the header file sent with every message (HelloRix needs
-- it; our copy in wa-media) and how many URL-button values it takes. Used when workflows switch account.
-- Adds a table only (Pride's HelloRix rows were filled from the 18 Dec template check).
create table if not exists public.wa_template_extras (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  account_id uuid not null,
  template text not null,
  media_url text,
  button_count integer not null default 0,
  updated_at timestamptz not null default now(),
  primary key (account_id, template)
);
alter table public.wa_template_extras enable row level security;
drop policy if exists wa_template_extras_read on public.wa_template_extras;
create policy wa_template_extras_read on public.wa_template_extras for select to authenticated using (private.is_member(tenant_id));
