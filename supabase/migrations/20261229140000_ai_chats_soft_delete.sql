-- Pride AI → Delete chat: soft delete (the row stays, deleted_at marks it; it leaves the list)
alter table public.ai_chats add column if not exists deleted_at timestamptz;
