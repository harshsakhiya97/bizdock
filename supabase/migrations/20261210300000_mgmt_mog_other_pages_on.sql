-- Amiett: switch on the Magic of Gratitude and Other courses report pages (Reports menu).
update public.tenants set extra_pages = array_append(extra_pages, '/mgmt/magic-of-gratitude')
 where id = 'a9bcb05d-64c1-4037-8812-e659303ae35e' and not ('/mgmt/magic-of-gratitude' = any(extra_pages));
update public.tenants set extra_pages = array_append(extra_pages, '/mgmt/other-courses')
 where id = 'a9bcb05d-64c1-4037-8812-e659303ae35e' and not ('/mgmt/other-courses' = any(extra_pages));
