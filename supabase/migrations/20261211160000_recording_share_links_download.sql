-- Share popup → Allow download (off by default): the watch page hides the player's Download option.
alter table public.recording_share_links add column if not exists allow_download boolean not null default false;
