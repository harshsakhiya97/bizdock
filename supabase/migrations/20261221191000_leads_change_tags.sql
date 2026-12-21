-- Leads list: add or remove tags on many leads at once (bulk bar "Add tag" / "Remove tag").
-- Only the tags change (nothing else is touched or deleted); needs Leads → Edit; each lead gets an activity line.
create or replace function public.leads_change_tags(p_ids uuid[], p_add text[], p_remove text[])
returns integer
language plpgsql security definer set search_path to ''
as $$
declare
  v_add text[] := (select coalesce(array_agg(distinct t), '{}') from (select nullif(trim(x), '') t from unnest(coalesce(p_add, '{}')) x) s where t is not null);
  v_rem text[] := (select coalesce(array_agg(distinct t), '{}') from (select nullif(trim(x), '') t from unnest(coalesce(p_remove, '{}')) x) s where t is not null);
  n integer;
begin
  if cardinality(v_add) = 0 and cardinality(v_rem) = 0 then raise exception 'Pick a tag.'; end if;
  if exists (select 1 from public.leads l where l.id = any(p_ids) and not private.has_permission(l.tenant_id, 'leads', 'edit')) then
    raise exception 'You don''t have permission to edit these leads.';
  end if;
  with ch as (
    update public.leads l
       set tags = (select coalesce(array_agg(distinct t order by t), '{}') from unnest(l.tags || v_add) t where t <> all (v_rem)),
           updated_at = now()
     where l.id = any(p_ids)
       and (not (l.tags @> v_add) or l.tags && v_rem)
    returning l.id, l.tenant_id
  ), act as (
    insert into public.lead_activities (tenant_id, lead_id, kind, note, member_id)
    select ch.tenant_id, ch.id, 'note',
           concat_ws(' · ', case when cardinality(v_add) > 0 then 'Tag added: ' || array_to_string(v_add, ', ') end,
                            case when cardinality(v_rem) > 0 then 'Tag removed: ' || array_to_string(v_rem, ', ') end),
           private.my_member_id(ch.tenant_id)
      from ch
    returning 1
  )
  select count(*) into n from ch;
  return n;
end $$;
grant execute on function public.leads_change_tags(uuid[], text[], text[]) to authenticated;
