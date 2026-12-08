-- Google Ads: several Google logins per workspace (each its own google_ads connection with its ad accounts),
-- like Google Drive. Only the "one connection per provider" rule changes; nothing is removed.
drop index if exists public.integrations_one_per_provider;
create unique index integrations_one_per_provider on public.integrations (tenant_id, provider)
  where provider <> all (array['facebook_ads', 'zoom', 'razorpay', 'google_drive', 'google_ads']);
