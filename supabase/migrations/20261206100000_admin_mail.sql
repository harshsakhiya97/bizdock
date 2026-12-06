-- BizDock admin → Email: the platform's own mailboxes (support@bizdock.in, tech@bizdock.in, …) read and answered
-- from the admin. System Connections → Email adds a mailbox (IMAP to receive, SMTP to send); the edge function
-- `mailbox` copies new mail into these tables every 2 minutes and sends / replies through the mailbox's SMTP.
-- Only platform owners see any of it. Only new tables, nothing existing changes.

-- ---------- mailboxes ----------
create table public.admin_mail_accounts (
  id uuid primary key default gen_random_uuid(),
  email text not null unique check (email = lower(email)),
  display_name text,
  username text not null,
  imap_host text not null,
  imap_port int not null default 993,
  smtp_host text not null,
  smtp_port int not null default 465,
  signature text,
  is_enabled boolean not null default true,
  status text not null default 'connected' check (status in ('connected', 'error')),
  last_error text,
  last_synced_at timestamptz,
  -- per folder: { inbox: { validity, uid }, sent: { validity, uid, path } }
  sync_state jsonb not null default '{}'::jsonb,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- the mailbox password: no policies, so only the edge function (service role) can read it
create table public.admin_mail_secrets (
  account_id uuid primary key references public.admin_mail_accounts (id) on delete cascade,
  password text not null,
  updated_at timestamptz not null default now()
);

-- ---------- conversations ----------
create table public.admin_mail_threads (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.admin_mail_accounts (id) on delete cascade,
  subject text,
  -- the other people in it (not the mailbox itself), for the list
  participants text,
  snippet text,
  last_message_at timestamptz not null default now(),
  message_count int not null default 0,
  unread_count int not null default 0,
  has_inbox boolean not null default false,
  has_sent boolean not null default false,
  has_attachments boolean not null default false,
  created_at timestamptz not null default now()
);
create index admin_mail_threads_list on public.admin_mail_threads (account_id, last_message_at desc);
create index admin_mail_threads_last on public.admin_mail_threads (last_message_at desc);

create table public.admin_mail_messages (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.admin_mail_accounts (id) on delete cascade,
  thread_id uuid not null references public.admin_mail_threads (id) on delete cascade,
  folder text not null check (folder in ('inbox', 'sent')),
  uid bigint,
  message_id text,
  in_reply_to text,
  refs text[] not null default '{}',
  from_name text,
  from_email text,
  to_list jsonb not null default '[]'::jsonb,
  cc_list jsonb not null default '[]'::jsonb,
  bcc_list jsonb not null default '[]'::jsonb,
  reply_to text,
  subject text,
  text_body text,
  html_body text,
  snippet text,
  sent_at timestamptz not null default now(),
  is_read boolean not null default false,
  -- [{ name, type, size, path }] (path in the private bucket admin-mail; null when too big to copy)
  attachments jsonb not null default '[]'::jsonb,
  sent_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);
create unique index admin_mail_messages_uid on public.admin_mail_messages (account_id, folder, uid) where uid is not null;
create index admin_mail_messages_mid on public.admin_mail_messages (account_id, message_id);
create index admin_mail_messages_thread on public.admin_mail_messages (thread_id, sent_at);

-- ---------- who can see it: platform owners ----------
alter table public.admin_mail_accounts enable row level security;
alter table public.admin_mail_secrets enable row level security;
alter table public.admin_mail_threads enable row level security;
alter table public.admin_mail_messages enable row level security;

create policy admin_mail_accounts_owner on public.admin_mail_accounts
  for select to authenticated using (private.is_platform_owner());
create policy admin_mail_accounts_owner_upd on public.admin_mail_accounts
  for update to authenticated using (private.is_platform_owner()) with check (private.is_platform_owner());
create policy admin_mail_accounts_owner_del on public.admin_mail_accounts
  for delete to authenticated using (private.is_platform_owner());
create policy admin_mail_threads_owner on public.admin_mail_threads
  for select to authenticated using (private.is_platform_owner());
create policy admin_mail_messages_owner on public.admin_mail_messages
  for select to authenticated using (private.is_platform_owner());

-- ---------- a thread's list line, worked out again from its messages ----------
create or replace function public.admin_mail_refresh_thread(p_thread uuid) returns void
language sql security definer set search_path = '' as $$
  update public.admin_mail_threads t set
    message_count = s.n,
    unread_count = s.unread,
    has_inbox = s.inb,
    has_sent = s.snt,
    has_attachments = s.att,
    last_message_at = s.last_at,
    snippet = s.snippet,
    subject = coalesce(t.subject, s.subject)
  from (
    select count(*)::int n,
      count(*) filter (where not m.is_read and m.folder = 'inbox')::int unread,
      bool_or(m.folder = 'inbox') inb,
      bool_or(m.folder = 'sent') snt,
      bool_or(jsonb_array_length(m.attachments) > 0) att,
      max(m.sent_at) last_at,
      (array_agg(m.snippet order by m.sent_at desc))[1] snippet,
      (array_agg(m.subject order by m.sent_at))[1] subject
    from public.admin_mail_messages m where m.thread_id = p_thread
  ) s
  where t.id = p_thread and s.n > 0;
$$;
revoke all on function public.admin_mail_refresh_thread(uuid) from public, anon, authenticated;

-- unread conversations (for the menu)
create or replace function public.admin_mail_unread() returns int
language sql stable security definer set search_path = '' as $$
  select case when private.is_platform_owner()
    then (select count(*)::int from public.admin_mail_threads t
          join public.admin_mail_accounts a on a.id = t.account_id and a.is_enabled
          where t.unread_count > 0)
    else 0 end;
$$;
grant execute on function public.admin_mail_unread() to authenticated;

-- ---------- attachments: private bucket, platform owners can read ----------
insert into storage.buckets (id, name, public) values ('admin-mail', 'admin-mail', false)
on conflict (id) do nothing;
create policy admin_mail_files_owner on storage.objects
  for select to authenticated using (bucket_id = 'admin-mail' and private.is_platform_owner());

-- ---------- new mail every 2 minutes ----------
create or replace function private.kick_admin_mail() returns void
language sql security definer set search_path = '' as $$
  select net.http_post(
    url := 'https://tnnjudehqalkgglzkfik.supabase.co/functions/v1/mailbox',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', public.workflow_cron_secret()),
    body := '{"action":"sync"}'::jsonb,
    timeout_milliseconds := 120000
  );
$$;
do $$
begin
  perform cron.unschedule('admin-mail') where exists (select 1 from cron.job where jobname = 'admin-mail');
  perform cron.schedule('admin-mail', '*/2 * * * *', $c$
    select private.kick_admin_mail() where exists (select 1 from public.admin_mail_accounts where is_enabled);
  $c$);
end $$;
