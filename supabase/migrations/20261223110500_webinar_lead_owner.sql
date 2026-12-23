-- Webinar → Workflow config → Lead owner, for a webinar not connected to a funnel (with a funnel, the funnel's own
-- owner setting gives it, as before). Its setting is in wf_config (assign_mode, assign_members). A registered lead
-- with no owner gets one: the one person, or the next active member (round robin) — same as the funnel's.
alter table public.webinars add column if not exists assign_cursor integer not null default 0;

create or replace function private.webinar_reg_owner()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
declare
  w record;
  members uuid[];
  pool uuid[];
  n int;
  pos int;
begin
  if new.lead_id is null then return null; end if;
  select id, funnel_id, wf_config into w from public.webinars where id = new.webinar_id;
  if w.id is null or w.funnel_id is not null then return null; end if;
  if coalesce(w.wf_config->>'assign_mode', 'none') not in ('single', 'round_robin') then return null; end if;
  if not exists (select 1 from public.leads l where l.id = new.lead_id and l.owner_id is null) then return null; end if;
  select coalesce(array_agg(x::uuid), '{}') into members
  from jsonb_array_elements_text(coalesce(w.wf_config->'assign_members', '[]'::jsonb)) x
  where x ~ '^[0-9a-fA-F-]{36}$';
  select coalesce(array_agg(m order by ord), '{}') into pool
  from unnest(members) with ordinality as u(m, ord)
  where exists (select 1 from public.tenant_members t where t.id = u.m and t.status = 'active');
  n := coalesce(array_length(pool, 1), 0);
  if n = 0 then return null; end if;
  if w.wf_config->>'assign_mode' = 'single' then
    update public.leads set owner_id = pool[1] where id = new.lead_id and owner_id is null;
  else
    update public.webinars set assign_cursor = assign_cursor + 1 where id = w.id returning assign_cursor into pos;
    update public.leads set owner_id = pool[((pos - 1) % n) + 1] where id = new.lead_id and owner_id is null;
  end if;
  return null;
exception when others then
  return null;
end $$;

drop trigger if exists webinar_registrations_owner on public.webinar_registrations;
create trigger webinar_registrations_owner
  after insert or update of lead_id on public.webinar_registrations
  for each row execute function private.webinar_reg_owner();
