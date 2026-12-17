-- Leads / Students search also matches the TagMango user id (leads.extra->>'tagmango_id'), 6+ characters.
do $m$
declare d text;
begin
  select pg_get_functiondef(p.oid) into d from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public' and p.proname='leads_page';
  if position('tagmango_id' in d) = 0 then
    d := replace(d,
      $a$or (v_digits is not null and length(v_digits) >= 4 and regexp_replace(b.phone, '\D', '', 'g') like '%' || v_digits || '%'))$a$,
      $a$or (v_digits is not null and length(v_digits) >= 4 and regexp_replace(b.phone, '\D', '', 'g') like '%' || v_digits || '%')
            or (length(v_q) >= 6 and lower(b.extra->>'tagmango_id') like '%' || v_q || '%'))$a$);
    if position('tagmango_id' in d) = 0 then raise exception 'search clause not found'; end if;
    execute d;
  end if;
end $m$;
