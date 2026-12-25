-- Webinar types (Masters → Webinar types) on webinars. Parikshit runs two: Parenting Webinar and Parenting Coach Webinar.
-- match_tags: the imported lead tags that belong to a type (old leads carry their webinar only as a tag).
alter table public.webinars add column if not exists webinar_type_id uuid references public.webinar_types(id) on delete set null;
alter table public.webinar_types add column if not exists match_tags text[] not null default '{}';
create index if not exists webinars_webinar_type_idx on public.webinars (webinar_type_id) where webinar_type_id is not null;

-- Parikshit: his two types; the starting ones (Free webinar, Paid masterclass — used nowhere) switched off, kept
insert into public.webinar_types (tenant_id, name, is_active, sort_order, match_tags)
select '6d760abd-7ccd-49f3-8a02-1ee712d7983b', x.name, true, x.o, x.tags
  from (values ('Parenting Webinar', 1, array['OSP Webinar 2026']),
               ('Parenting Coach Webinar', 2, array['Coach Webinar 2025', 'Coach Webinar 2026'])) x(name, o, tags)
 where not exists (select 1 from public.webinar_types t where t.tenant_id = '6d760abd-7ccd-49f3-8a02-1ee712d7983b' and t.name = x.name);
update public.webinar_types set is_active = false
 where tenant_id = '6d760abd-7ccd-49f3-8a02-1ee712d7983b' and name in ('Free webinar', 'Paid masterclass');
-- the existing "Parenting Webinar" webinar gets its type
update public.webinars w set webinar_type_id = t.id
  from public.webinar_types t
 where w.tenant_id = '6d760abd-7ccd-49f3-8a02-1ee712d7983b' and t.tenant_id = w.tenant_id
   and t.name = 'Parenting Webinar' and w.title = 'Parenting Webinar' and w.webinar_type_id is null;

-- Leads list: filter by webinar type — registered for a webinar of that type, or carries one of its imported tags.
-- One more argument at the end with a default: every client's call works as before.
do $$
declare
  old_sig text := 'public.leads_page_tagged(uuid,text,text,uuid,uuid,text,date,date,uuid,text,integer,integer,uuid,uuid,boolean,uuid[],uuid[],text[],uuid[],text,integer,text[],uuid[],uuid[])';
  def text;
begin
  if to_regprocedure(old_sig) is null then return; end if;
  def := pg_get_functiondef(old_sig::regprocedure);
  if position('p_wtypes' in def) > 0 then return; end if;
  def := replace(def, 'p_webinars uuid[] DEFAULT NULL::uuid[])', 'p_webinars uuid[] DEFAULT NULL::uuid[], p_wtypes uuid[] DEFAULT NULL::uuid[])');
  def := replace(def, '       and (coalesce(cardinality(p_webinars), 0) = 0',
                      '       and (coalesce(cardinality(p_wtypes), 0) = 0'
                      || ' or exists (select 1 from public.webinar_registrations wr2 join public.webinars w2 on w2.id = wr2.webinar_id where wr2.lead_id = b.id and wr2.moved_to_event is null and w2.webinar_type_id = any (p_wtypes))'
                      || ' or b.tags && (select coalesce(array_agg(mt), ''{}'') from public.webinar_types wt cross join unnest(wt.match_tags) mt where wt.id = any (p_wtypes) and wt.tenant_id = p_tenant))'
                      || chr(10) || '       and (coalesce(cardinality(p_webinars), 0) = 0');
  if position('p_wtypes uuid[]' in def) = 0 or position('w2.webinar_type_id = any (p_wtypes)' in def) = 0 then
    raise exception 'leads_page_tagged: text not found';
  end if;
  execute 'drop function ' || old_sig;
  execute def;
  execute 'grant execute on function public.leads_page_tagged(uuid,text,text,uuid,uuid,text,date,date,uuid,text,integer,integer,uuid,uuid,boolean,uuid[],uuid[],text[],uuid[],text,integer,text[],uuid[],uuid[],uuid[]) to authenticated';
end $$;
