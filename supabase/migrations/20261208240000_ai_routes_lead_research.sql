-- System Connections → AI order: a "Lead research" row too (Lead page → Research: Gemini first, Claude when it is busy /
-- fails, as set there). Allows one more feature value; nothing removed.
alter table public.ai_routes drop constraint if exists ai_routes_feature_check;
alter table public.ai_routes add constraint ai_routes_feature_check check (feature = any (array['lead_insight', 'insights', 'ai_call_template', 'lead_research']));
