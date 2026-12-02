-- Amiett: Students → 1-1 Consultations (the lead meetings, like Webinars) in the menu
update public.tenants set extra_pages = array_append(coalesce(extra_pages, '{}'), '/consultations')
 where id = 'a9bcb05d-64c1-4037-8812-e659303ae35e' and not ('/consultations' = any (coalesce(extra_pages, '{}')));
