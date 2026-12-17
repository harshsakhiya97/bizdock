-- Amiett: switch on the Vision Board 2027 report page (Reports menu).
update public.tenants set extra_pages = array_append(extra_pages, '/mgmt/vision-board-2027')
 where id = 'a9bcb05d-64c1-4037-8812-e659303ae35e' and not ('/mgmt/vision-board-2027' = any(extra_pages));
