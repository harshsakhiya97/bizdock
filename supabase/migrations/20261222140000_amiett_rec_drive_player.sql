-- Dr. Amiett Kumar: recordings play from BizDock Drive (app deployed with the player); its checked Supabase copies are then removed.
update public.tenants
   set extra_pages = array_append(coalesce(extra_pages, '{}'), 'rec-drive-player')
 where id = 'a9bcb05d-64c1-4037-8812-e659303ae35e' and not ('rec-drive-player' = any(coalesce(extra_pages, '{}')));
