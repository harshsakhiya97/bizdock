-- System Connections: several accounts on every card (TagMango, Callyzer, Gemini, Claude, AI Calling, FlexiFunnels…).
-- Only the "one per provider" rule changes (no data touched); each extra account carries its own name (label).
create unique index if not exists integrations_one_per_provider_v2 on public.integrations (tenant_id, provider)
  where provider <> all (array['facebook_ads','zoom','razorpay','google_drive','google_ads','email','whatsapp',
    'tagmango','callyzer','gemini','claude','hellorix','flexifunnels','voice_call','perisclaw']);
drop index if exists public.integrations_one_per_provider;
-- two accounts of one provider can't share a name
create unique index if not exists integrations_account_name on public.integrations (tenant_id, provider, lower(label))
  where label is not null and provider in ('tagmango','callyzer','gemini','claude','hellorix','flexifunnels','voice_call','perisclaw');
