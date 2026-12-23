-- Webinar → Workflow config: what was picked (funnel, webhook, workflows, templates) is kept on the webinar, so another
-- webinar can copy it. And in Pride, Dr. Amiett Kumar and Parikshit Sir (flag 'webinar-lead-tags'), every lead
-- registered for a webinar (any way: its form, the uploaded list, course students, Zoom's form, a copy to a later date)
-- is tagged with the webinar's name.

alter table public.webinars add column if not exists wf_config jsonb;

update public.tenants set extra_pages = array_append(coalesce(extra_pages, '{}'), 'webinar-lead-tags')
 where (id in ('cfdf9009-0f78-4041-83c1-1975ce98e234', 'a9bcb05d-64c1-4037-8812-e659303ae35e') or name = 'Parikshit sir')
   and not ('webinar-lead-tags' = any (coalesce(extra_pages, '{}')));

create or replace function private.webinar_reg_tag_lead()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
begin
  update public.leads l
     set tags = array_append(coalesce(l.tags, '{}'), w.title)
    from public.webinars w
    join public.tenants t on t.id = w.tenant_id and 'webinar-lead-tags' = any (coalesce(t.extra_pages, '{}'))
   where w.id = new.webinar_id and l.id = new.lead_id
     and coalesce(btrim(w.title), '') <> ''
     and not (w.title = any (coalesce(l.tags, '{}')));
  return null;
exception when others then
  return null;
end $$;

drop trigger if exists webinar_registrations_tag_lead on public.webinar_registrations;
create trigger webinar_registrations_tag_lead
  after insert on public.webinar_registrations
  for each row execute function private.webinar_reg_tag_lead();
