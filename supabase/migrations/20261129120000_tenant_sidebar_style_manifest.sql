-- A full workspace look ('manifest': maroon & gold, serif headings, own menu layout) as a sidebar_style choice.
alter table public.tenants drop constraint tenants_sidebar_style_check;
alter table public.tenants add constraint tenants_sidebar_style_check check (sidebar_style = any (array['light','dark','manifest']));
update public.tenants set sidebar_style='manifest', primary_color='#410c20' where tenant_key='tk_a037dadb8def6783';
