-- wati-webhook: one database call per event, and status events for messages the CRM never sent are dropped.
-- A WATI broadcast sent from WATI itself (thousands of numbers) used to send ~1,000 events a minute, each one a key
-- lookup + an insert; that used up the database connections and every workspace's app stopped loading.
-- Now: key → workspace and the insert happen in one call, and a "sent / delivered / read / failed" event is only kept
-- when the CRM sent that number a WhatsApp in the last 3 days (otherwise there is no log to update anyway).

create or replace function public.wati_event_in(p_key text, p_payload jsonb, p_phone text default null)
returns text
language plpgsql
security definer
set search_path to ''
as $$
declare v_tenant uuid;
begin
  select tenant_id into v_tenant from public.whatsapp_hooks where key = p_key;
  if v_tenant is null then return 'unknown'; end if;
  if coalesce(p_phone, '') <> '' and not exists (
       select 1 from public.whatsapp_logs
        where tenant_id = v_tenant and private.ph10(phone) = private.ph10(p_phone)
          and direction = 'out' and sent_at > now() - interval '3 days') then
    return 'skipped';
  end if;
  insert into public.wati_events (tenant_id, payload) values (v_tenant, p_payload);
  return 'queued';
end $$;

revoke all on function public.wati_event_in(text, jsonb, text) from public, anon, authenticated;
grant execute on function public.wati_event_in(text, jsonb, text) to service_role;
