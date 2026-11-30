-- Rows per page up to 10,000 on the page-by-page lists (was capped at 200). Applied live 30 Nov 2026.
do $m$
declare f text; d text;
begin
  foreach f in array array['public.leads_page', 'public.tm_payments_page', 'public.tm_payment_rows', 'public.purchases_page'] loop
    select pg_get_functiondef(p.oid) into d from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname || '.' || p.proname = f;
    if position(', 200);' in d) = 0 then continue; end if;
    d := replace(d, ', 200);', ', 10000);');
    execute d;
  end loop;
end $m$;
