-- ONO: wrong PINs on the site's Listening page (/ono-social), so a PIN cannot be guessed. The address is kept only as a hash, for a day.
create table if not exists ono.social_tries (
  id bigint generated always as identity primary key,
  who text not null,
  at bigint not null
);
create index if not exists social_tries_at on ono.social_tries (at);
alter table ono.social_tries enable row level security;
revoke all on ono.social_tries from public, anon, authenticated;
drop policy if exists ono_api_all on ono.social_tries;
create policy ono_api_all on ono.social_tries for all to ono_api using (true) with check (true);
grant select, insert, delete on ono.social_tries to ono_api;
