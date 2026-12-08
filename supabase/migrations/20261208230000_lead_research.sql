-- Lead research (Lead page → Research): a public business profile of a lead, made by the lead-research function
-- (the lead's website + Gemini with Google Search). Each run is a row (Research again keeps the earlier ones).
-- Settings per workspace: the offers the fit score is judged for, and "our business" text. Adds tables only.
create table if not exists public.lead_research (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  lead_id uuid not null references public.leads(id) on delete cascade,
  offer text not null default 'all',
  status text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed')),
  attempts integer not null default 0,
  headline text,
  result jsonb,
  sources jsonb,
  website jsonb,
  quick_links jsonb,
  search_used boolean,
  error text,
  requested_by uuid,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz
);
create index if not exists lead_research_lead on public.lead_research (lead_id, created_at desc);
create index if not exists lead_research_open on public.lead_research (status) where status in ('queued', 'running');
alter table public.lead_research enable row level security;
drop policy if exists lead_research_read on public.lead_research;
create policy lead_research_read on public.lead_research for select to authenticated using (private.lead_visible(lead_id));

create table if not exists public.lead_research_settings (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  our_business text,
  -- [{ key, label, text }]: the offers a lead's fit is judged for ("all" = whichever suits best)
  offers jsonb not null default '[]'::jsonb,
  -- the Gemini model for research (empty = gemini-flash-latest)
  model text,
  updated_at timestamptz not null default now(),
  updated_by uuid
);
alter table public.lead_research_settings enable row level security;
drop policy if exists lead_research_settings_read on public.lead_research_settings;
create policy lead_research_settings_read on public.lead_research_settings for select to authenticated using (private.is_member(tenant_id));

create or replace function public.lead_research_settings_save(p_tenant uuid, p_our_business text, p_offers jsonb)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not private.has_permission(p_tenant, 'masters', 'edit') then raise exception 'Your role can’t change the lead research settings.'; end if;
  insert into public.lead_research_settings (tenant_id, our_business, offers, updated_at, updated_by)
  values (p_tenant, nullif(trim(p_our_business), ''), coalesce(p_offers, '[]'::jsonb), now(), private.my_member_id(p_tenant))
  on conflict (tenant_id) do update set our_business = excluded.our_business, offers = excluded.offers, updated_at = now(), updated_by = excluded.updated_by;
end $$;
revoke all on function public.lead_research_settings_save(uuid, text, jsonb) from public, anon;
grant execute on function public.lead_research_settings_save(uuid, text, jsonb) to authenticated;
