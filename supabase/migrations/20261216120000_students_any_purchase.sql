-- Parikshit: anyone with a purchase (also ₹0: free course, 100% coupon, WON sheet) counts as a Student.
-- Only the Parikshit-only list functions change; the shared leads_page is untouched.
do $$
declare d text; f text;
begin
  foreach f in array array['leads_page_tagged','lead_tag_counts'] loop
    select pg_get_functiondef(min(p.oid)) into d from pg_proc p where p.proname = f and p.pronamespace = 'public'::regnamespace;
    if position('students-any-purchase' in d) > 0 then continue; end if;
    d := replace(d, '''courses-from-tagmango'' = any (coalesce(t.extra_pages, ''{}''))',
                    'coalesce(t.extra_pages, ''{}'') && array[''courses-from-tagmango'', ''students-any-purchase'']');
    execute d;
  end loop;
end $$;

update public.tenants set extra_pages = array_append(coalesce(extra_pages, '{}'), 'students-any-purchase')
 where id = '6d760abd-7ccd-49f3-8a02-1ee712d7983b' and not ('students-any-purchase' = any (coalesce(extra_pages, '{}')));
