-- ONO: Creator Rates opens its first page from an index, not by sorting the whole table. Indexes only.
create index if not exists idx_oi_rates_list on ono.oi_creators ((rate_own is null), followers desc nulls last) where status in ('ok', 'new');
create index if not exists idx_oi_rate_own on ono.oi_creators (id) where rate_own is not null;
create index if not exists idx_oi_read on ono.oi_creators (platform, category) where status = 'ok' and posts is not null;
create index if not exists idx_oi_listed on ono.oi_creators (platform, category) where status in ('ok', 'new');
