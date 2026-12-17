-- System Connections → FlexiFunnels (webhook only: FlexiFunnels has no seller API).
-- The connection keeps the funnel its leads go to and the two funnel webhooks (opt-ins, purchases) it made.
alter table public.integrations drop constraint if exists integrations_provider_check;
alter table public.integrations add constraint integrations_provider_check check (provider = any (array[
  'whatsapp', 'callyzer', 'zoom', 'voice_call', 'perisclaw', 'facebook_ads', 'razorpay', 'google_ads', 'gemini', 'hellorix', 'claude', 'tagmango', 'flexifunnels'
]::text[]));
