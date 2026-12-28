-- ONO: one row for each filter combination asked from Instagram's creator marketplace, with where the reading stopped. Only adds.
create table if not exists ono.oi_harvest (key text primary key, params text not null, hint text, level int not null default 1, after text, pages int not null default 0,
  seen int not null default 0, fresh int not null default 0, rate real not null default 1, dry int not null default 0, done int not null default 0, error text, at bigint not null default 0);
grant select, insert, update, delete on ono.oi_harvest to ono_api;
