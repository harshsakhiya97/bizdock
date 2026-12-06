-- Email mailboxes can be on cPanel, Gmail / Google Workspace, Zoho, Yahoo or another service (System Connections → Email)
alter table public.admin_mail_accounts add column if not exists provider text not null default 'cpanel';
