-- ONO: which Instagram creators were already looked up on YouTube under the same name (1 YouTube unit each). Only adds.
create table if not exists ono.oi_yt_same (handle text primary key, at bigint not null, channel text);
grant select, insert, update, delete on ono.oi_yt_same to ono_api;
create index if not exists idx_oi_ig_ok_size on ono.oi_creators (followers desc nulls last) where platform = 'ig' and status = 'ok';
