-- TagMango as a System Connection (courses, students, purchases)
alter table public.integrations drop constraint integrations_provider_check;
alter table public.integrations add constraint integrations_provider_check check (provider = any (array['whatsapp','callyzer','zoom','voice_call','perisclaw','facebook_ads','razorpay','google_ads','gemini','hellorix','claude','tagmango']));
-- Dr. Amiett Kumar: TagMango, WhatsApp (Interakt), Facebook Ads, Google Ads, Gemini AI, AI Calling, Zoom
update public.tenants set connections = '{"tagmango":{"allowed":true},"whatsapp":{"allowed":true,"provider":"interakt"},"facebook_ads":{"allowed":true},"google_ads":{"allowed":true},"gemini":{"allowed":true},"hellorix":{"allowed":true},"zoom":{"allowed":true},"callyzer":{"allowed":false},"razorpay":{"allowed":false},"claude":{"allowed":false},"voice_call":{"allowed":false},"perisclaw":{"allowed":false}}'::jsonb
 where tenant_key='tk_a037dadb8def6783';
