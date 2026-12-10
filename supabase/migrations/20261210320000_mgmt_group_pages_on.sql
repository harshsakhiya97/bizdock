-- Amiett: switch on the Dark Meditation, Aadhyaa Shakti and Advanced courses report pages (Reports menu).
update public.tenants t set extra_pages = t.extra_pages || array(select p from unnest(array['/mgmt/dark-meditation', '/mgmt/aadhyaa-shakti', '/mgmt/advanced-courses']) p where not (p = any(t.extra_pages)))
 where t.id = 'a9bcb05d-64c1-4037-8812-e659303ae35e';
