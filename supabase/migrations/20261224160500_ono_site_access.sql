-- the site server's own login: only this schema, few connections. Its password and the background key are made here and never leave the database.
create table if not exists private.ono_secrets (id integer primary key default 1 check (id = 1), db_password text not null, internal_key text not null);
do $$
declare pw text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
begin
  insert into private.ono_secrets (db_password, internal_key) values (pw, replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')) on conflict do nothing;
  select db_password into pw from private.ono_secrets;
  if not exists (select 1 from pg_roles where rolname = 'ono_api') then create role ono_api login connection limit 15; end if;
  execute format('alter role ono_api with password %L', pw);
end $$;
alter role ono_api set search_path = ono;
alter role ono_api set statement_timeout = '60s';
revoke all on schema ono from public, anon, authenticated;
grant usage on schema ono to ono_api;
grant select, insert, update, delete on all tables in schema ono to ono_api;
grant usage, select, update on all sequences in schema ono to ono_api;
grant execute on all functions in schema ono to ono_api;

create or replace function public.ono_api_secrets() returns jsonb language sql stable security definer set search_path = '' as
$$ select jsonb_build_object('db_password', db_password, 'internal_key', internal_key) from private.ono_secrets $$;
revoke all on function public.ono_api_secrets() from public, anon, authenticated;
grant execute on function public.ono_api_secrets() to service_role;

-- what the logged-in person may do on the creator pages (their team's access)
create or replace function public.ono_panel_me() returns jsonb language sql stable security definer set search_path = '' as $$
  select case when private.is_member(t.id) or private.is_platform_owner() then jsonb_build_object(
    'id', auth.uid(), 'name', coalesce(p.full_name, p.email), 'email', p.email,
    'can', jsonb_build_object(
      'listen', private.has_permission(t.id, 'listening', 'view'), 'listen_edit', private.has_permission(t.id, 'listening', 'edit'),
      'rates', private.has_permission(t.id, 'creator_rates', 'view'), 'rates_edit', private.has_permission(t.id, 'creator_rates', 'edit'),
      'cpv', private.has_permission(t.id, 'category_rates', 'view'), 'cpv_edit', private.has_permission(t.id, 'category_rates', 'edit'),
      'data', private.has_permission(t.id, 'creators_data', 'view'), 'data_edit', private.has_permission(t.id, 'creators_data', 'edit'),
      'keys', private.has_permission(t.id, 'settings', 'edit'))) end
  from public.tenants t left join public.profiles p on p.id = auth.uid()
  where t.tenant_key = 'tk_260b1c74827651d9'
$$;
revoke all on function public.ono_panel_me() from public, anon;
grant execute on function public.ono_panel_me() to authenticated;

-- a request from the site becomes a lead of Influencer Marketing (same phone: that lead is updated). The site never fails because of it.
create or replace function ono.lead_to_crm() returns trigger language plpgsql security definer set search_path = '' as $$
declare biz uuid; r jsonb;
begin
  begin
    select b.id into biz from public.businesses b join public.tenants t on t.id = b.tenant_id
    where t.tenant_key = 'tk_260b1c74827651d9' and b.type = 'BRAND-DEALS' and b.is_active order by b.sort_order limit 1;
    r := private.ingest_lead(biz, null, null, jsonb_strip_nulls(jsonb_build_object(
      'name', new.name, 'phone', new.phone, 'email', new.email, 'lead_source', 'Website', 'brand', new.brand, 'budget', new.budget,
      'campaign_goal', new.goal, 'start', new.timeline, 'searched_for', new.brief, 'site_request', 'OI-' || lpad(new.id::text, 4, '0'),
      'creators_chosen', (select string_agg(concat(c ->> 'name', ' (@', c ->> 'username', ')'), ', ') from jsonb_array_elements(new.creators::jsonb) c))),
      'webhook', false, null);
    update ono.oi_leads set crm_lead_id = (r ->> 'lead_id')::uuid where id = new.id;
  exception when others then
    update ono.oi_leads set crm_error = left(sqlerrm, 300) where id = new.id;
  end;
  return null;
end $$;
revoke all on function ono.lead_to_crm() from public;
drop trigger if exists lead_to_crm on ono.oi_leads;
-- not for old requests moved from the previous database
create trigger lead_to_crm after insert on ono.oi_leads for each row when (new.created_at >= to_char((now() at time zone 'utc') - interval '1 hour', 'YYYY-MM-DD HH24:MI:SS')) execute function ono.lead_to_crm();

-- background reading (Instagram, YouTube, Listening): does nothing until ono.settings 'auto_reading' is '1'
create or replace function private.ono_tick() returns void language plpgsql security definer set search_path = '' as $$
begin
  if coalesce((select value from ono.settings where key = 'auto_reading'), '0') <> '1' then return; end if;
  perform net.http_post(url := 'https://tnnjudehqalkgglzkfik.supabase.co/functions/v1/ono-api/internal/tick', body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-internal-key', (select internal_key from private.ono_secrets)), timeout_milliseconds := 10000);
end $$;
revoke all on function private.ono_tick() from public;
insert into ono.settings (key, value) values ('auto_reading', '0'), ('jobs_max_parallel', '4') on conflict do nothing;
insert into storage.buckets (id, name, public) values ('ono-media', 'ono-media', false) on conflict do nothing;
select cron.schedule('ono-tick', '* * * * *', 'select private.ono_tick()');
