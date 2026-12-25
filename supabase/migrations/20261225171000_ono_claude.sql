-- OnO Creators: System Connections → Claude API is also used by Listening (fact check, reports, briefings).
-- The site's server reads the key, model and monthly US$ limit from ono.settings. Only this workspace's Claude row;
-- turning the card off or disconnecting empties the key. Saving a connection never fails because of it.
create or replace function private.ono_claude_sync() returns trigger language plpgsql security definer set search_path = '' as $$
declare c jsonb;
begin
  begin
    select i.config into c from public.integrations i
    where i.tenant_id = 'c7d57821-714f-4692-9df8-d9f4931188cd' and i.provider = 'claude' and i.is_enabled and nullif(trim(i.config ->> 'api_key'), '') is not null
    order by i.connected_at limit 1;
    insert into ono.settings (key, value) values
      ('claude_api_key', coalesce(trim(c ->> 'api_key'), '')),
      ('claude_model', coalesce(trim(c ->> 'model'), '')),
      ('claude_month_usd', coalesce(trim(c ->> 'limit_usd'), ''))
    on conflict (key) do update set value = excluded.value;
  exception when others then
    raise warning 'ono_claude_sync: %', sqlerrm;
  end;
  return null;
end $$;
revoke all on function private.ono_claude_sync() from public;

create trigger integrations_ono_claude_save after insert or update of config, is_enabled on public.integrations for each row
when (new.provider = 'claude' and new.tenant_id = 'c7d57821-714f-4692-9df8-d9f4931188cd') execute function private.ono_claude_sync();
create trigger integrations_ono_claude_delete after delete on public.integrations for each row
when (old.provider = 'claude' and old.tenant_id = 'c7d57821-714f-4692-9df8-d9f4931188cd') execute function private.ono_claude_sync();

-- the card is shown for this workspace
update public.tenants set connections = coalesce(connections, '{}'::jsonb) || '{"claude": {"allowed": true}}'::jsonb where id = 'c7d57821-714f-4692-9df8-d9f4931188cd';
