-- Several client apps live on one domain in their own folders (pride.viralsakhiya.com/pride/, /happy-os/, …): a domain is
-- now unique per folder (domain + base path), not per domain. The apps find their workspace by its key, so this only
-- decides the address their links use. Parikshit Sir's address: https://pride.viralsakhiya.com/happy-os/ (was
-- pj.viralsakhiya.com, which doesn't serve the app). No data removed.
create unique index if not exists tenant_domains_domain_path on public.tenant_domains (domain, (trim(both '/' from coalesce(base_path, ''))));
alter table public.tenant_domains drop constraint if exists tenant_domains_domain_key;

update public.tenant_domains
   set domain = 'pride.viralsakhiya.com', base_path = '/happy-os/'
 where tenant_id = '6d760abd-7ccd-49f3-8a02-1ee712d7983b' and domain = 'pj.viralsakhiya.com';
