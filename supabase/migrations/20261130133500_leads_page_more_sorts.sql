-- Leads / Students column sorting both ways: the reverse of each order, and by number of purchases. Applied live 30 Nov 2026.
do $m$
declare d text;
begin
  select pg_get_functiondef(p.oid) into d from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'leads_page';
  if position('name_desc' in d) = 0 then
    d := replace(d, $a$case when p_sort = 'since' then f.first_date end desc nulls last,$a$,
      $a$case when p_sort = 'since' then f.first_date end desc nulls last,
       case when p_sort = 'name_desc' then lower(f.first_name || ' ' || coalesce(f.last_name, '')) end desc,
       case when p_sort = 'last_purchase_asc' then f.last_date end asc nulls last,
       case when p_sort = 'revenue_asc' then f.paid end asc nulls last,
       case when p_sort = 'follow_up_desc' then f.next_follow_up_at end desc nulls last,
       case when p_sort = 'since_asc' then f.first_date end asc nulls last,
       case when p_sort = 'purchases' then f.purchases end desc nulls last,
       case when p_sort = 'purchases_asc' then f.purchases end asc nulls last,$a$);
    if position('name_desc' in d) = 0 then raise exception 'sort clause not found'; end if;
    execute d;
  end if;
end $m$;
