-- System Connections → AI order: a "Listening" row for OnO Creators (Gemini first, Claude when it fails, or as set there).
-- One more feature value is allowed; nothing removed. The site's server reads the row from ono.settings.
alter table public.ai_routes drop constraint if exists ai_routes_feature_check;
alter table public.ai_routes add constraint ai_routes_feature_check check (feature = any (array['lead_insight', 'insights', 'ai_call_template', 'lead_research', 'listening']));

create or replace function private.ono_ai_order_sync() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  begin
    insert into ono.settings (key, value) values ('ai_order_listening', jsonb_build_object('enabled', new.enabled, 'levels', new.levels, 'fail_on', to_jsonb(new.fail_on))::text)
    on conflict (key) do update set value = excluded.value;
  exception when others then
    raise warning 'ono_ai_order_sync: %', sqlerrm;
  end;
  return null;
end $$;
revoke all on function private.ono_ai_order_sync() from public;
create trigger ai_routes_ono_listening after insert or update on public.ai_routes for each row
when (new.feature = 'listening' and new.tenant_id = 'c7d57821-714f-4692-9df8-d9f4931188cd') execute function private.ono_ai_order_sync();
