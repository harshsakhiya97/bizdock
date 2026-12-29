-- ONO: the three lines the background work asks every few minutes (posts reader, AI sorting, names asked on the site) come from small indexes.
-- With 90,000 waiting names each question read 130 MB of the shared database. Indexes only.
create index if not exists idx_oi_fast_line on ono.oi_creators ((cm_seen > 0) desc, followers desc nulls last, id) where platform = 'ig' and status = 'new' and category is not null and synced_at = 0 and cm_at = 0;
create index if not exists idx_oi_sort_line on ono.oi_creators (tag_level, tries, followers desc nulls last) where status in ('new','ok') and (tag_level = 0 or (tag_level = 1 and caps is not null));
create index if not exists idx_oi_wait_source on ono.oi_creators (source) where platform = 'ig' and status = 'new' and synced_at = 0;
