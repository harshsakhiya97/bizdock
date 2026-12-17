-- Amiett Leads → Board: three columns, each read page by page from the database (tens of thousands of leads):
--   leads           no follow-up planned, not "not interested"
--   followups       a follow-up planned (next_follow_up_at), not "not interested"
--   not_interested  category Not interested
-- leads_page gets p_board (empty = the whole list, as before).
select private.patch_fn(
  'public.leads_page(uuid,text,text,uuid,uuid,text,date,date,uuid,text,integer,integer,uuid,uuid,boolean,uuid[],uuid[],text[],uuid[])',
  'public.leads_page(uuid,text,text,uuid,uuid,text,date,date,uuid,text,integer,integer,uuid,uuid,boolean,uuid[],uuid[],text[],uuid[])',
  array[
    'p_courses uuid[] DEFAULT NULL::uuid[])',
    'p_courses uuid[] DEFAULT NULL::uuid[], p_board text DEFAULT NULL::text)',
    '       and (coalesce(cardinality(p_temps), 0) = 0',
    '       and (p_board is null
            or (p_board = ''not_interested'' and b.temperature = ''not_interested'')
            or (p_board = ''followups'' and b.temperature is distinct from ''not_interested'' and b.next_follow_up_at is not null)
            or (p_board = ''leads'' and b.temperature is distinct from ''not_interested'' and b.next_follow_up_at is null))
       and (coalesce(cardinality(p_temps), 0) = 0'
  ]);
grant execute on function public.leads_page(uuid,text,text,uuid,uuid,text,date,date,uuid,text,integer,integer,uuid,uuid,boolean,uuid[],uuid[],text[],uuid[],text) to anon, authenticated, service_role;
