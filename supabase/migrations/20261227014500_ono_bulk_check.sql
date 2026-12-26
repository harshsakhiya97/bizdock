-- ONO: when Meta's marketplace was asked for 25 names at once whether they are there (0 = not asked yet). Only adds.
alter table ono.oi_creators add column if not exists cm_seen bigint not null default 0;
create index if not exists idx_oi_unseen on ono.oi_creators (followers desc nulls last) where platform = 'ig' and status = 'new' and cm_at = 0 and cm_seen = 0;
