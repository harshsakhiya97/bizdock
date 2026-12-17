-- System Connections → Social media tracker: allow the 'social_tracker' provider (the save failed the provider check),
-- and mask its secret fields like every other key (YouTube API key, Meta token, Apify token, Google / Meta app secrets).
-- Only adds to the two lists.
alter table public.integrations drop constraint if exists integrations_provider_check;
alter table public.integrations add constraint integrations_provider_check check (provider = any (array[
  'whatsapp','callyzer','zoom','voice_call','perisclaw','facebook_ads','razorpay','google_ads','gemini','hellorix','claude','tagmango','flexifunnels','google_drive',
  'social_tracker']));

create or replace function private.integration_secret_keys() returns text[]
language sql immutable set search_path = '' as $$
  select array['api_key','access_token','key_secret','client_secret','developer_token','refresh_token','api_token','webhook_secret',
               'youtube_api_key','meta_ig_token','apify_token','google_client_secret','fb_app_secret']
$$;
