-- ONO: creators are read from the biggest account to the smallest. Two small indexes for that order, indexes only.
create index if not exists idx_oi_wait_size on ono.oi_creators (followers desc nulls last) where platform = 'ig' and status = 'new' and synced_at = 0;
create index if not exists idx_oi_aud_size on ono.oi_creators (followers desc nulls last) where platform = 'ig' and status = 'ok' and audience_at = 0;
