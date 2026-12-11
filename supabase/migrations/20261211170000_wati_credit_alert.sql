-- WhatsApp · WATI balance: saved every 30 min (and whenever System Connections opens), so the Owner dashboard's
-- Alerts can show "WATI balance is low" when it drops below ₹500.
create table if not exists public.wa_credit_balance (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  integration_id uuid references public.integrations(id) on delete set null,
  credit numeric,
  currency text,
  free_left integer,
  checked_at timestamptz,
  error text
);
alter table public.wa_credit_balance enable row level security;
drop policy if exists "wa_credit_balance: read" on public.wa_credit_balance;
create policy "wa_credit_balance: read" on public.wa_credit_balance for select to authenticated using (private.is_member(tenant_id));
grant select on public.wa_credit_balance to authenticated;

-- pending WATI calls (pg_net): fired by the tick, read on the next tick
create table if not exists private.wati_credit_reqs (
  request_id bigint primary key,
  tenant_id uuid not null,
  integration_id uuid not null,
  created_at timestamptz not null default now()
);

create or replace function private.wati_credit_tick()
 returns void
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare r record; resp record; d jsonb;
begin
  -- 1) read answers that came back
  for r in select q.* from private.wati_credit_reqs q loop
    select status_code, content, error_msg into resp from net._http_response where id = r.request_id;
    if not found then
      if r.created_at < now() - interval '15 minutes' then delete from private.wati_credit_reqs where request_id = r.request_id; end if;
      continue;
    end if;
    begin d := resp.content::jsonb; exception when others then d := null; end;
    if resp.status_code = 200 and d ? 'credit' then
      insert into public.wa_credit_balance (tenant_id, integration_id, credit, currency, free_left, checked_at, error)
      values (r.tenant_id, r.integration_id, (d->>'credit')::numeric, coalesce(d->>'currency', 'INR'),
              nullif(d->>'remaining_free_conversations_count', '')::int, now(), null)
      on conflict (tenant_id) do update set integration_id = excluded.integration_id, credit = excluded.credit, currency = excluded.currency,
        free_left = excluded.free_left, checked_at = excluded.checked_at, error = null;
    else
      insert into public.wa_credit_balance (tenant_id, integration_id, error) values (r.tenant_id, r.integration_id, coalesce(resp.error_msg, 'WATI error ' || resp.status_code))
      on conflict (tenant_id) do update set error = excluded.error;
    end if;
    delete from private.wati_credit_reqs where request_id = r.request_id;
  end loop;

  -- 2) ask WATI again for each connected WATI workspace not checked in the last 30 minutes
  insert into private.wati_credit_reqs (request_id, tenant_id, integration_id)
  select net.http_get(
           url := regexp_replace(trim(i.config->>'api_endpoint'), '^(https://[^/]+).*$', '\1') || '/api/ext/v3/account/credits',
           headers := jsonb_build_object('Authorization', 'Bearer ' || regexp_replace(trim(i.config->>'access_token'), '^Bearer\s+', '', 'i'), 'accept', 'application/json'),
           timeout_milliseconds := 20000),
         i.tenant_id, i.id
    from public.integrations i
    left join public.wa_credit_balance w on w.tenant_id = i.tenant_id
   where i.provider = 'whatsapp' and i.is_enabled and i.config->>'vendor' = 'wati'
     and coalesce(i.config->>'api_endpoint', '') ~ '^https://' and coalesce(i.config->>'access_token', '') <> ''
     and (w.checked_at is null or w.checked_at < now() - interval '30 minutes')
     and not exists (select 1 from private.wati_credit_reqs q where q.tenant_id = i.tenant_id);
end;
$function$;
revoke all on function private.wati_credit_tick() from public, anon, authenticated;

select cron.unschedule('wati-credit') where exists (select 1 from cron.job where jobname = 'wati-credit');
select cron.schedule('wati-credit', '*/5 * * * *', 'select private.wati_credit_tick()');

-- Owner dashboard → Alerts: WATI balance below ₹500 (checked in the last day)
do $do$
declare def text := pg_get_functiondef('public.owner_alerts(uuid, uuid)'::regprocedure);
        anchor text := $a$    select 6, 'warn', 'recording',$a$;
begin
  if position('''whatsapp_balance''' in def) > 0 then return; end if;
  if position(anchor in def) = 0 then raise exception 'owner_alerts: anchor not found'; end if;
  def := replace(def, anchor, $n$    select 5, 'bad', 'whatsapp_balance',
           'WhatsApp (WATI) balance is low: ' || case when coalesce(w.currency, 'INR') = 'INR' then '₹' else w.currency || ' ' end
             || to_char(w.credit, 'FM99,99,990.00') || '. Add balance so messages keep going', '/integrations'
      from public.wa_credit_balance w, b
     where w.tenant_id = p_tenant and w.credit < 500 and w.checked_at > now() - interval '1 day'
       and exists (select 1 from public.integrations i where i.tenant_id = p_tenant and i.provider = 'whatsapp' and i.is_enabled and i.config->>'vendor' = 'wati')
    union all
$n$ || anchor);
  execute def;
end
$do$;
