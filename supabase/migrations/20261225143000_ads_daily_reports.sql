-- Daily ads report on WhatsApp: yesterday's spend, spend per funnel, CPL per funnel and what changed, sent at 00:15 IST
-- by the daily-ads-report function (HelloRix template daily_ads_report). Additive only.
create table if not exists public.ads_daily_reports (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id),
  name text not null default 'Daily ads report',
  phones text[] not null default '{}',
  wa_account_id uuid not null references public.integrations(id),
  template text not null default 'daily_ads_report',
  language text default 'en',
  is_active boolean not null default true,
  last_sent_for date,
  created_at timestamptz not null default now()
);
alter table public.ads_daily_reports enable row level security;
drop policy if exists ads_daily_reports_read on public.ads_daily_reports;
create policy ads_daily_reports_read on public.ads_daily_reports for select to authenticated
  using (private.is_member(tenant_id) or private.is_platform_owner());

create table if not exists public.ads_daily_report_runs (
  id uuid primary key default gen_random_uuid(),
  report_id uuid not null references public.ads_daily_reports(id),
  tenant_id uuid not null references public.tenants(id),
  day date not null,
  params jsonb,
  sent jsonb,
  errors jsonb,
  is_test boolean not null default false,
  created_at timestamptz not null default now()
);
alter table public.ads_daily_report_runs enable row level security;
drop policy if exists ads_daily_report_runs_read on public.ads_daily_report_runs;
create policy ads_daily_report_runs_read on public.ads_daily_report_runs for select to authenticated
  using (private.is_member(tenant_id) or private.is_platform_owner());

create or replace function private.kick_daily_ads_report()
returns void
language sql security definer set search_path to ''
as $$
  select net.http_post(
    url := 'https://tnnjudehqalkgglzkfik.supabase.co/functions/v1/daily-ads-report',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', public.workflow_cron_secret()),
    body := '{"action":"cron"}'::jsonb,
    timeout_milliseconds := 150000
  );
$$;
-- 18:45 UTC = 00:15 India time; again at 01:15 IST in case the first run missed (a report sent for the day is skipped)
select cron.schedule('daily-ads-report', '45 18,19 * * *', $c$
  select private.kick_daily_ads_report() where exists (select 1 from public.ads_daily_reports where is_active);
$c$);
