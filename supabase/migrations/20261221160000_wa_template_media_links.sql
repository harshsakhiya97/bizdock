-- WhatsApp → Change video: one link per template per WhatsApp account (WATI / HelloRix…) for its header video / image / PDF.
-- Every send of that template from a workflow uses this link (it wins over a step's own header link), so changing it in one
-- place changes it everywhere. WATI: the template's header must be a variable named {{header_url}} for the link to apply.
-- Additive only.
create table if not exists public.wa_template_media_links (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id),
  account_id uuid not null references public.integrations(id),
  template text not null,
  media_url text,
  updated_by uuid,
  updated_at timestamptz not null default now(),
  unique (account_id, template)
);
alter table public.wa_template_media_links enable row level security;
drop policy if exists wa_template_media_links_read on public.wa_template_media_links;
create policy wa_template_media_links_read on public.wa_template_media_links for select to authenticated
  using (private.is_member(tenant_id) or private.is_platform_owner());

-- set (or clear, with an empty link) a template's header link on one account
create or replace function public.wa_media_link_set(p_account uuid, p_template text, p_url text)
returns void
language plpgsql security definer set search_path to ''
as $$
declare t uuid; u text := nullif(trim(coalesce(p_url, '')), '');
begin
  select tenant_id into t from public.integrations where id = p_account and provider = 'whatsapp';
  if t is null then raise exception 'WhatsApp account not found.'; end if;
  if not (private.has_permission(t, 'whatsapp', 'templates') or private.is_platform_owner()) then
    raise exception 'You don''t have permission to change template videos.';
  end if;
  if coalesce(trim(p_template), '') = '' then raise exception 'Pick the template.'; end if;
  if u is not null and u !~* '^https://' then raise exception 'The link must start with https://'; end if;
  insert into public.wa_template_media_links (tenant_id, account_id, template, media_url, updated_by, updated_at)
  values (t, p_account, trim(p_template), u, private.my_member_id(t), now())
  on conflict (account_id, template) do update set media_url = excluded.media_url, updated_by = excluded.updated_by, updated_at = now();
end $$;
grant execute on function public.wa_media_link_set(uuid, text, text) to authenticated;
