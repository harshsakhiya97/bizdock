-- views of the creator's last 8 reels, oldest first (the bars in the creator's pop-up)
alter table public.creators add column last_reels bigint[] not null default '{}';
