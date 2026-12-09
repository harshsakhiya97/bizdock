-- Lead category master, per funnel (Masters → Follow-up outcomes → Lead categories).
-- The six built-in categories (New, Hot, Warm, Cold, Not interested, Closed) stay as they are for every funnel;
-- a workspace can add its own categories to a funnel (shown only on that funnel's leads, in that workspace).
-- Adds a table and functions; the leads.temperature check is widened so a lead can hold an added category's key.
-- No data is changed or deleted.

create table if not exists public.lead_categories (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  funnel_id uuid not null references public.funnels(id) on delete cascade,
  key text not null check (key ~ '^c_[a-z0-9_]{1,60}$'),
  label text not null check (length(trim(label)) between 1 and 40),
  tone text not null default 'badge-brand',
  after_key text not null default 'cold',   -- shown right after this built-in category
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  unique (tenant_id, funnel_id, key)
);
create index if not exists lead_categories_tenant on public.lead_categories (tenant_id, funnel_id);
alter table public.lead_categories enable row level security;
drop policy if exists lead_categories_read on public.lead_categories;
create policy lead_categories_read on public.lead_categories for select to authenticated using (private.is_member(tenant_id));

-- built-ins as before, plus an added category's key (c_…)
alter table public.leads drop constraint if exists leads_temperature_check;
alter table public.leads add constraint leads_temperature_check
  check (temperature = any (array['new','hot','warm','cold','not_interested','closed']) or temperature ~ '^c_[a-z0-9_]{1,60}$');

-- add (p_id null) or edit an added category
create or replace function public.lead_category_save(p_tenant uuid, p_id uuid, p_funnel uuid, p_label text, p_tone text, p_after text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_key text; v_label text := trim(coalesce(p_label, ''));
begin
  if not private.has_permission(p_tenant, 'masters', 'edit') then raise exception 'Your role can’t change the lead categories.'; end if;
  if v_label = '' then raise exception 'Give the category a name.'; end if;
  if p_after not in ('new','hot','warm','cold','not_interested','closed') then raise exception 'Pick where the category goes.'; end if;
  if p_tone not in ('badge-brand','badge-danger','badge-warning','badge-info','badge-muted','badge-success') then raise exception 'Pick a colour.'; end if;
  if not exists (select 1 from public.funnels where id = p_funnel and tenant_id = p_tenant) then raise exception 'Pick a funnel.'; end if;
  if lower(v_label) in ('new','hot','warm','cold','not interested','closed')
     or exists (select 1 from public.lead_categories where tenant_id = p_tenant and funnel_id = p_funnel and lower(label) = lower(v_label) and id is distinct from p_id) then
    raise exception 'This funnel already has a category named "%".', v_label;
  end if;
  if p_id is null then
    v_key := 'c_' || left(trim(both '_' from regexp_replace(lower(v_label), '[^a-z0-9]+', '_', 'g')), 40);
    if v_key = 'c_' then v_key := 'c_cat'; end if;
    -- the same name in another funnel gets the same key (so filters across funnels match)
    if exists (select 1 from public.lead_categories where tenant_id = p_tenant and funnel_id = p_funnel and key = v_key) then
      v_key := v_key || '_' || substr(md5(random()::text), 1, 4);
    end if;
    insert into public.lead_categories (tenant_id, funnel_id, key, label, tone, after_key, created_by)
    values (p_tenant, p_funnel, v_key, v_label, p_tone, p_after, private.my_member_id(p_tenant)) returning id into v_id;
  else
    update public.lead_categories set label = v_label, tone = p_tone, after_key = p_after, updated_at = now()
     where id = p_id and tenant_id = p_tenant returning id into v_id;
    if v_id is null then raise exception 'Category not found.'; end if;
  end if;
  return v_id;
end $$;
revoke all on function public.lead_category_save(uuid, uuid, uuid, text, text, text) from public, anon;
grant execute on function public.lead_category_save(uuid, uuid, uuid, text, text, text) to authenticated;

-- show / hide in the funnel's pick-list (leads that have it keep it)
create or replace function public.lead_category_set_active(p_tenant uuid, p_id uuid, p_on boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not private.has_permission(p_tenant, 'masters', 'edit') then raise exception 'Your role can’t change the lead categories.'; end if;
  update public.lead_categories set is_active = p_on, updated_at = now() where id = p_id and tenant_id = p_tenant;
end $$;
revoke all on function public.lead_category_set_active(uuid, uuid, boolean) from public, anon;
grant execute on function public.lead_category_set_active(uuid, uuid, boolean) to authenticated;

-- how many leads of the funnel hold each added category
create or replace function public.lead_category_counts(p_tenant uuid)
returns table (id uuid, leads bigint) language sql stable security definer set search_path = '' as $$
  select c.id, (select count(*) from public.leads l where l.tenant_id = c.tenant_id and l.funnel_id = c.funnel_id and l.temperature = c.key)
    from public.lead_categories c where c.tenant_id = p_tenant and private.is_member(p_tenant)
$$;
revoke all on function public.lead_category_counts(uuid) from public, anon;
grant execute on function public.lead_category_counts(uuid) to authenticated;

-- delete: only a category no lead has (else hide it)
create or replace function public.lead_category_delete(p_tenant uuid, p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare c record;
begin
  if not private.has_permission(p_tenant, 'masters', 'edit') then raise exception 'Your role can’t change the lead categories.'; end if;
  select * into c from public.lead_categories where id = p_id and tenant_id = p_tenant;
  if c.id is null then return; end if;
  if exists (select 1 from public.leads l where l.tenant_id = p_tenant and l.temperature = c.key and l.funnel_id = c.funnel_id) then
    raise exception 'Some leads have this category, so it can’t be deleted. Hide it instead.';
  end if;
  delete from public.lead_categories where id = p_id;
end $$;
revoke all on function public.lead_category_delete(uuid, uuid) from public, anon;
grant execute on function public.lead_category_delete(uuid, uuid) to authenticated;
