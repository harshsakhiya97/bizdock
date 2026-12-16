-- A deleted team is kept, only hidden: roles.archived_at set (its KRAs, tasks and the history of who was in it stay).
-- Added column only; no data changes. Apps that don't read it see no difference.
alter table public.roles add column if not exists archived_at timestamptz;
comment on column public.roles.archived_at is 'Set when the team (role) is deleted from Team Members; the role is hidden, not removed.';
