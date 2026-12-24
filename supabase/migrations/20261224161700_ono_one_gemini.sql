-- OnO Creators: one Gemini key for the whole panel. System Connections → Gemini AI is also the key of the creator site and Listening
-- (the site's server reads it from ono.settings). Only this workspace's Gemini rows; saving a connection never fails because of it.
create or replace function private.ono_gemini_sync() returns trigger language plpgsql security definer set search_path = '' as $$
declare k text;
begin
  begin
    select nullif(trim(i.config ->> 'api_key'), '') into k from public.integrations i join public.tenants t on t.id = i.tenant_id
    where t.tenant_key = 'tk_260b1c74827651d9' and i.provider = 'gemini' and i.is_enabled and nullif(trim(i.config ->> 'api_key'), '') is not null
    order by i.connected_at limit 1;
    insert into ono.settings (key, value) values ('oi_key_gemini_api_key', coalesce(k, '')), ('gemini_api_key', coalesce(k, ''))
    on conflict (key) do update set value = excluded.value;
  exception when others then
    raise warning 'ono_gemini_sync: %', sqlerrm;
  end;
  return null;
end $$;
revoke all on function private.ono_gemini_sync() from public;

create trigger integrations_ono_gemini_save after insert or update of config, is_enabled on public.integrations for each row
when (new.provider = 'gemini' and new.tenant_id = 'c7d57821-714f-4692-9df8-d9f4931188cd') execute function private.ono_gemini_sync();
create trigger integrations_ono_gemini_delete after delete on public.integrations for each row
when (old.provider = 'gemini' and old.tenant_id = 'c7d57821-714f-4692-9df8-d9f4931188cd') execute function private.ono_gemini_sync();

-- the key the creator site uses today becomes the workspace's Gemini connection
insert into public.integrations (tenant_id, provider, config, status, is_enabled)
select 'c7d57821-714f-4692-9df8-d9f4931188cd', 'gemini', jsonb_build_object('api_key', s.value, 'model', 'gemini-flash-lite-latest', 'monthly_limit', '', 'price_in', '', 'price_out', ''), 'connected', true
from ono.settings s where s.key = 'oi_key_gemini_api_key' and s.value <> ''
  and not exists (select 1 from public.integrations i where i.tenant_id = 'c7d57821-714f-4692-9df8-d9f4931188cd' and i.provider = 'gemini');
