-- ONO Brand research: the reels a creator made for brands are kept, also when they are older than the last posts we store.
alter table ono.oi_creators add column if not exists brand_posts text;
