-- Email for client workspaces: System Connections → Email connects a mailbox (Sign in with Gmail, or Custom: IMAP to
-- receive, SMTP to send); the edge function `tenant-mail` copies new mail into these tables every 2 minutes and
-- sends / replies / marks read / archives / labels through Gmail or the mailbox's server. Side menu → Email reads them.
-- Only additions: one more allowed integrations.provider ('email'), new tables, new functions, one cron job.

-- ---------- the mailbox is an integrations row (provider 'email', config.kind 'gmail' | 'custom') ----------
alter table public.integrations drop constraint if exists integrations_provider_check;
alter table public.integrations add constraint integrations_provider_check check (provider = any (array[
  'whatsapp', 'callyzer', 'zoom', 'voice_call', 'perisclaw', 'facebook_ads', 'razorpay', 'google_ads', 'gemini',
  'hellorix', 'claude', 'tagmango', 'flexifunnels', 'google_drive', 'social_tracker', 'email'
]));

-- Custom mailbox password: no policies, so only the edge function (service role) reads it.
-- (Gmail's login is in google_oauth_tokens, like Google Drive.)
create table if not exists public.tenant_mail_secrets (
  integration_id uuid primary key references public.integrations (id) on delete cascade,
  password text not null,
  updated_at timestamptz not null default now()
);
alter table public.tenant_mail_secrets enable row level security;

-- ---------- Gmail labels of a mailbox ----------
create table if not exists public.tenant_mail_labels (
  integration_id uuid not null references public.integrations (id) on delete cascade,
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  ext_id text not null,
  name text not null,
  type text not null default 'user',
  color text,
  primary key (integration_id, ext_id)
);

-- ---------- conversations ----------
create table if not exists public.tenant_mail_threads (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  integration_id uuid not null references public.integrations (id) on delete cascade,
  -- Gmail's thread id (custom mailboxes: null, threads are found by Message-ID / References)
  ext_thread_id text,
  subject text,
  participants text,
  snippet text,
  last_message_at timestamptz not null default now(),
  message_count int not null default 0,
  unread_count int not null default 0,
  has_inbox boolean not null default false,
  has_sent boolean not null default false,
  has_attachments boolean not null default false,
  archived boolean not null default false,
  starred boolean not null default false,
  labels text[] not null default '{}',
  -- the lead this conversation is with (matched on the email address)
  lead_id uuid references public.leads (id) on delete set null,
  created_at timestamptz not null default now()
);
create unique index if not exists tenant_mail_threads_ext on public.tenant_mail_threads (integration_id, ext_thread_id) where ext_thread_id is not null;
create index if not exists tenant_mail_threads_list on public.tenant_mail_threads (integration_id, last_message_at desc);
create index if not exists tenant_mail_threads_lead on public.tenant_mail_threads (lead_id) where lead_id is not null;

create table if not exists public.tenant_mail_messages (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  integration_id uuid not null references public.integrations (id) on delete cascade,
  thread_id uuid not null references public.tenant_mail_threads (id) on delete cascade,
  folder text not null check (folder in ('inbox', 'sent')),
  -- Gmail message id, or 'inbox:<uid>' / 'sent:<uid>' on a custom mailbox
  ext_id text,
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
  labels text[] not null default '{}',
  attachments jsonb not null default '[]'::jsonb,
  sent_by uuid references public.tenant_members (id) on delete set null,
  created_at timestamptz not null default now()
);
create unique index if not exists tenant_mail_messages_ext on public.tenant_mail_messages (integration_id, ext_id) where ext_id is not null;
create index if not exists tenant_mail_messages_thread on public.tenant_mail_messages (thread_id, sent_at);
create index if not exists tenant_mail_messages_mid on public.tenant_mail_messages (integration_id, message_id);

-- ---------- who sees it: members with Email access; a personal mailbox only its owner ----------
create or replace function private.mail_can(p_integration uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.integrations i
    where i.id = p_integration and i.provider = 'email'
      and private.is_member(i.tenant_id)
      and (
        (i.owner_member_id is not null and i.owner_member_id = private.my_member_id(i.tenant_id))
        or (i.owner_member_id is null and private.has_permission(i.tenant_id, 'email', 'view'))
      )
  );
$$;
revoke all on function private.mail_can(uuid) from public, anon;
grant execute on function private.mail_can(uuid) to authenticated;

alter table public.tenant_mail_labels enable row level security;
alter table public.tenant_mail_threads enable row level security;
alter table public.tenant_mail_messages enable row level security;
drop policy if exists "tenant mail labels: read" on public.tenant_mail_labels;
create policy "tenant mail labels: read" on public.tenant_mail_labels for select to authenticated using (private.mail_can(integration_id));
drop policy if exists "tenant mail threads: read" on public.tenant_mail_threads;
create policy "tenant mail threads: read" on public.tenant_mail_threads for select to authenticated using (private.mail_can(integration_id));
drop policy if exists "tenant mail messages: read" on public.tenant_mail_messages;
create policy "tenant mail messages: read" on public.tenant_mail_messages for select to authenticated using (private.mail_can(integration_id));

-- the mailboxes a member can open (for the Email page; integrations itself is readable only with Settings access)
create or replace function public.tenant_mailboxes(p_tenant uuid)
returns table (id uuid, kind text, email text, display_name text, status text, last_error text, last_synced_at timestamptz, personal boolean, unread int)
language sql stable security definer set search_path = '' as $$
  select i.id, i.config->>'kind', i.config->>'email', coalesce(i.config->>'display_name', i.label), i.status, i.last_error,
    nullif(i.config->>'last_synced_at', '')::timestamptz, i.owner_member_id is not null,
    (select count(*)::int from public.tenant_mail_threads t where t.integration_id = i.id and t.unread_count > 0 and not t.archived)
  from public.integrations i
  where i.tenant_id = p_tenant and i.provider = 'email' and i.is_enabled and private.mail_can(i.id)
  order by i.connected_at;
$$;
revoke all on function public.tenant_mailboxes(uuid) from public, anon;
grant execute on function public.tenant_mailboxes(uuid) to authenticated;

-- a thread's list line, worked out again from its messages
create or replace function public.tenant_mail_refresh_thread(p_thread uuid) returns void
language sql security definer set search_path = '' as $$
  update public.tenant_mail_threads t set
    message_count = s.n,
    unread_count = s.unread,
    has_inbox = s.inb,
    has_sent = s.snt,
    has_attachments = s.att,
    last_message_at = s.last_at,
    snippet = s.snippet,
    subject = coalesce(t.subject, s.subject),
    labels = s.labels
  from (
    select count(*)::int n,
      count(*) filter (where not m.is_read and m.folder = 'inbox')::int unread,
      bool_or(m.folder = 'inbox') inb,
      bool_or(m.folder = 'sent') snt,
      bool_or(jsonb_array_length(m.attachments) > 0) att,
      max(m.sent_at) last_at,
      (array_agg(m.snippet order by m.sent_at desc))[1] snippet,
      (array_agg(m.subject order by m.sent_at))[1] subject,
      coalesce((select array_agg(distinct l) from public.tenant_mail_messages m2, unnest(m2.labels) l where m2.thread_id = p_thread), '{}') labels
    from public.tenant_mail_messages m where m.thread_id = p_thread
  ) s
  where t.id = p_thread and s.n > 0;
$$;
revoke all on function public.tenant_mail_refresh_thread(uuid) from public, anon, authenticated;

-- To / Cc suggestions: people already in this workspace's mail, and its leads
create or replace function public.tenant_mail_contacts(p_tenant uuid, p_q text default '')
returns table (name text, address text)
language sql stable security definer set search_path = '' as $$
  with q as (select lower(trim(coalesce(p_q, ''))) q),
  people as (
    select m.from_name name, lower(m.from_email) address from public.tenant_mail_messages m
    where m.tenant_id = p_tenant and m.from_email like '%@%' and private.mail_can(m.integration_id)
    union all
    select trim(concat_ws(' ', l.first_name, l.last_name)), lower(l.email) from public.leads l
    where l.tenant_id = p_tenant and l.email like '%@%' and private.can_see_lead(l.tenant_id, l.business_id, l.owner_id)
  )
  select (array_agg(p.name) filter (where nullif(trim(p.name), '') is not null))[1], p.address
  from people p, q
  where private.is_member(p_tenant) and (q.q = '' or strpos(p.address, q.q) > 0 or strpos(lower(coalesce(p.name, '')), q.q) > 0)
  group by p.address
  order by count(*) desc
  limit 8;
$$;
revoke all on function public.tenant_mail_contacts(uuid, text) from public, anon;
grant execute on function public.tenant_mail_contacts(uuid, text) to authenticated;

-- ---------- attachments: private bucket ----------
insert into storage.buckets (id, name, public) values ('tenant-mail', 'tenant-mail', false) on conflict (id) do nothing;
-- the file path starts with the mailbox's id; anything else is refused without reading it as an id
create or replace function private.mail_can_path(p_name text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare v text := split_part(coalesce(p_name, ''), '/', 1);
begin
  if v !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then return false; end if;
  return private.mail_can(v::uuid);
end $$;
revoke all on function private.mail_can_path(text) from public, anon;
grant execute on function private.mail_can_path(text) to authenticated;
drop policy if exists tenant_mail_files_read on storage.objects;
create policy tenant_mail_files_read on storage.objects for select to authenticated
  using (bucket_id = 'tenant-mail' and private.mail_can_path(name));

-- ---------- new mail every 2 minutes ----------
create or replace function private.kick_tenant_mail() returns void
language sql security definer set search_path = '' as $$
  select net.http_post(
    url := 'https://tnnjudehqalkgglzkfik.supabase.co/functions/v1/tenant-mail',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', public.workflow_cron_secret()),
    body := '{"action":"sync"}'::jsonb,
    timeout_milliseconds := 150000
  );
$$;
do $$
begin
  perform cron.unschedule('tenant-mail') where exists (select 1 from cron.job where jobname = 'tenant-mail');
  perform cron.schedule('tenant-mail', '*/2 * * * *', $c$
    select private.kick_tenant_mail() where exists (
      select 1 from public.integrations where provider = 'email' and is_enabled and status <> 'disconnected' and coalesce(config->>'demo', '') <> 'true');
  $c$);
end $$;

-- a workspace can connect several mailboxes (like Zoom, Drive and the ad accounts): Email leaves the one-per-provider rule
create unique index if not exists integrations_one_per_provider_v2 on public.integrations (tenant_id, provider)
  where provider <> all (array['facebook_ads', 'zoom', 'razorpay', 'google_drive', 'google_ads', 'email']);
drop index if exists public.integrations_one_per_provider;
alter index public.integrations_one_per_provider_v2 rename to integrations_one_per_provider;
