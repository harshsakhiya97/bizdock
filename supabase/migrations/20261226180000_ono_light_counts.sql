-- ONO: small indexes for the counts and checks on ono.oi_creators, so that they never read the whole table (69 MB, posts and bios).
-- Only indexes on ONO's own table: nothing else changes and the API's schema cache is not reloaded.
create index if not exists idx_oi_live_light on ono.oi_creators (platform, tier, category) include (city, top_age, synced_at) where status = 'ok' and median_views is not null and formats is not null;
create index if not exists idx_oi_has_posts on ono.oi_creators (platform, status) where posts is not null;
create index if not exists idx_oi_has_score on ono.oi_creators (platform, status) where score is not null;
create index if not exists idx_oi_has_audience on ono.oi_creators (platform, status) where audience is not null;
create index if not exists idx_oi_untagged on ono.oi_creators (platform, status) where tag_level = 0;
create index if not exists idx_oi_retag on ono.oi_creators (platform, status) where tag_level = 1 and caps is not null;
create index if not exists idx_oi_gender_open on ono.oi_creators (id) where gender_by is null and coalesce(kind, 'creator') = 'creator' and name is not null and tagged_at > 0;
create index if not exists idx_oi_gender_ask on ono.oi_creators (followers desc) where gender_by = 'none' and status = 'ok';
