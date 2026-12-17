-- Amiett: switch on the Leads -> Customers report page (Reports menu).
update public.tenants set extra_pages = array_append(extra_pages, '/mgmt/leads')
 where id = 'a9bcb05d-64c1-4037-8812-e659303ae35e' and not ('/mgmt/leads' = any(extra_pages));
