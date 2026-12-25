-- Leads list: Webinar filter (Parikshit) — leads registered for any of the webinars picked (any of their dates).
-- One more argument, p_webinars, at the end with a default: every client's call works as before.
do $$
declare
  old_sig text := 'public.leads_page_tagged(uuid,text,text,uuid,uuid,text,date,date,uuid,text,integer,integer,uuid,uuid,boolean,uuid[],uuid[],text[],uuid[],text,integer,text[],uuid[])';
  def text;
begin
  if to_regprocedure(old_sig) is null then return; end if;
  def := pg_get_functiondef(old_sig::regprocedure);
  if position('p_webinars' in def) > 0 then return; end if;
  def := replace(def, 'p_statuses uuid[] DEFAULT NULL::uuid[])', 'p_statuses uuid[] DEFAULT NULL::uuid[], p_webinars uuid[] DEFAULT NULL::uuid[])');
  def := replace(def, '       and (coalesce(cardinality(p_statuses), 0) = 0',
                      '       and (coalesce(cardinality(p_webinars), 0) = 0 or exists (select 1 from public.webinar_registrations wr where wr.lead_id = b.id and wr.webinar_id = any (p_webinars) and wr.moved_to_event is null))' || chr(10) || '       and (coalesce(cardinality(p_statuses), 0) = 0');
  if position('p_webinars uuid[]' in def) = 0 or position('wr.webinar_id = any (p_webinars)' in def) = 0 then
    raise exception 'leads_page_tagged: text not found';
  end if;
  execute 'drop function ' || old_sig;
  execute def;
  execute 'grant execute on function public.leads_page_tagged(uuid,text,text,uuid,uuid,text,date,date,uuid,text,integer,integer,uuid,uuid,boolean,uuid[],uuid[],text[],uuid[],text,integer,text[],uuid[],uuid[]) to authenticated';
end $$;
