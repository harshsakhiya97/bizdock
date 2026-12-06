-- BizDock admin → Email: Schedule send. An email written now and sent later waits here; the 2-minute admin-mail cron
-- (mailbox function, action sync) sends the ones that are due. Cancelling only marks it cancelled. New table only.
create table public.admin_mail_outbox (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.admin_mail_accounts (id) on delete cascade,
  send_at timestamptz not null,
  status text not null default 'pending' check (status in ('pending', 'sending', 'sent', 'failed', 'cancelled')),
  error text,
  -- what the list shows
  to_text text not null default '',
  subject text,
  snippet text,
  -- the whole send request (to, cc, bcc, subject, text, html, attachments …)
  payload jsonb not null,
  thread_id uuid references public.admin_mail_threads (id) on delete set null,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  sent_at timestamptz
);
create index admin_mail_outbox_due on public.admin_mail_outbox (send_at) where status = 'pending';

alter table public.admin_mail_outbox enable row level security;
-- platform owners see them and can cancel (status → cancelled); sending is done by the edge function
create policy admin_mail_outbox_owner on public.admin_mail_outbox
  for select to authenticated using (private.is_platform_owner());
create policy admin_mail_outbox_owner_upd on public.admin_mail_outbox
  for update to authenticated using (private.is_platform_owner()) with check (private.is_platform_owner() and status = 'cancelled');
