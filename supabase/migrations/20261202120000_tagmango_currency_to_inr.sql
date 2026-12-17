-- TagMango orders paid in another currency (USD, EUR, …) are saved in rupees at that day's exchange rate.
-- Before this, the import saved the amount as it came ($11.99 became ₹11.99).
-- Rates: European Central Bank daily reference rates (api.frankfurter.dev), kept in fx_rates. A day with no rate
-- (weekend, holiday, today before it's published) uses the latest earlier one (up to 7 days back).
-- The purchase keeps the original currency and amounts (currency, fx_total, fx_gst, fx_refund) and the rate used.
-- The import sets them on every non-rupee order (new or already saved) and converts when the rate is there;
-- private.fx_tick (every 10 minutes) fetches missing rates and converts what's left. Only adds.

create table public.fx_rates (
  currency text not null,
  day date not null,
  inr numeric not null check (inr > 0),
  source text not null default 'ECB (frankfurter)',
  created_at timestamptz not null default now(),
  primary key (currency, day)
);
alter table public.fx_rates enable row level security;
create policy "fx_rates: read" on public.fx_rates for select to authenticated using (true);
grant select on public.fx_rates to authenticated;
revoke all on public.fx_rates from anon;

-- rate requests (pg_net), read back by fx_tick
create table private.fx_fetches (
  id bigint primary key,
  currency text not null,
  from_day date not null,
  to_day date not null,
  requested_at timestamptz not null default now(),
  done_at timestamptz,
  error text
);

alter table public.purchases
  add column currency text, add column fx_total numeric, add column fx_gst numeric, add column fx_refund numeric,
  add column fx_rate numeric, add column fx_rate_day date;
create index purchases_fx_todo_idx on public.purchases (currency, purchase_date) where currency is not null and fx_rate is null;

-- the rupee rate for a currency on a day: that day's, else the latest in the 7 days before
create or replace function private.fx_rate_on(p_cur text, p_day date) returns table (inr numeric, day date)
language sql stable set search_path to '' as $$
  select r.inr, r.day from public.fx_rates r where r.currency = upper(p_cur) and r.day <= p_day and r.day >= p_day - 7 order by r.day desc limit 1
$$;

-- a non-rupee purchase: amounts in rupees from its original ones (only what changed is written)
create or replace function private.fx_convert(p_pur uuid) returns boolean
language plpgsql security definer set search_path to '' as $$
declare p record; k record; v_total numeric; v_gst numeric; v_refund numeric;
begin
  select * into p from public.purchases where id = p_pur;
  if p.id is null or p.currency is null or upper(p.currency) = 'INR' or p.fx_total is null then return false; end if;
  select * into k from private.fx_rate_on(p.currency, p.purchase_date);
  if k.inr is null then return false; end if;
  v_total := round(p.fx_total * k.inr, 2);
  v_gst := round(coalesce(p.fx_gst, 0) * k.inr, 2);
  v_refund := case when coalesce(p.fx_refund, 0) > 0 then round(p.fx_refund * k.inr, 2) else p.refund_amount end;
  update public.purchases set total_amount = v_total, gst_amount = v_gst, price = greatest(v_total - v_gst, 0), refund_amount = v_refund,
         fx_rate = k.inr, fx_rate_day = k.day
   where id = p_pur
     and (total_amount, gst_amount, refund_amount, fx_rate, fx_rate_day) is distinct from (v_total, v_gst, v_refund, k.inr, k.day);
  -- the TagMango payment line: the same rupee amount (paid follows it)
  update public.purchase_payments set amount = v_total
   where purchase_id = p_pur and label = 'TagMango' and note = 'TagMango order ' || substring(p.external_ref from 10) and amount is distinct from v_total;
  return true;
end $$;

-- from the TagMango import: the order's currency and original amounts on its purchase, then convert
create or replace function private.tm_attach_fx(p_pur uuid, r jsonb) returns void
language plpgsql security definer set search_path to '' as $$
declare cur text := upper(nullif(trim(r->'payment'->>'currency'), ''));
begin
  if p_pur is null or cur is null or cur = 'INR' then return; end if;
  update public.purchases set currency = cur,
         fx_total = coalesce((r->'payment'->>'chargedAmount')::numeric, 0),
         fx_gst = coalesce((r->'payment'->>'gstAmount')::numeric, 0),
         fx_refund = case when r->'refund'->>'status' = 'completed' then coalesce((r->'refund'->>'amount')::numeric, 0) else 0 end
   where id = p_pur
     and (currency, fx_total, fx_gst, fx_refund) is distinct from
         (cur, coalesce((r->'payment'->>'chargedAmount')::numeric, 0), coalesce((r->'payment'->>'gstAmount')::numeric, 0),
          case when r->'refund'->>'status' = 'completed' then coalesce((r->'refund'->>'amount')::numeric, 0) else 0 end);
  perform private.fx_convert(p_pur);
end $$;

do $$
declare d text := pg_get_functiondef('public.tagmango_import(uuid,text,jsonb)'::regprocedure);
  marker text := E'        perform private.tm_attach_utm(';
begin
  if position('tm_attach_fx' in d) > 0 then return; end if;
  if position(marker in d) = 0 then raise exception 'tagmango_import: marker not found'; end if;
  d := replace(d, marker, E'        perform private.tm_attach_fx(v_pur, r);\n' || marker);
  execute d;
end $$;

-- every 10 minutes: read the rates that came back, ask for missing ones (one request per currency for the whole
-- date range, at most every 30 minutes), convert the purchases that now have a rate
create or replace function private.fx_tick() returns jsonb
language plpgsql security definer set search_path to '' as $$
declare f record; res record; js jsonb; n_rates int := 0; n_req int := 0; n_conv int := 0; c record; pid uuid;
begin
  for f in select * from private.fx_fetches where done_at is null loop
    select status_code, content, error_msg into res from net._http_response where id = f.id;
    if not found then
      if f.requested_at < now() - interval '1 hour' then update private.fx_fetches set done_at = now(), error = 'no answer' where id = f.id; end if;
      continue;
    end if;
    if res.status_code = 200 then
      js := res.content::jsonb;
      -- one day: {date, rates:{INR}} · a range: {rates:{day:{INR}}}
      if js ? 'date' and js->'rates' ? 'INR' then
        insert into public.fx_rates (currency, day, inr) values (f.currency, (js->>'date')::date, (js->'rates'->>'INR')::numeric) on conflict do nothing;
        n_rates := n_rates + 1;
      else
        insert into public.fx_rates (currency, day, inr)
        select f.currency, e.key::date, (e.value->>'INR')::numeric from jsonb_each(js->'rates') e where e.value ? 'INR'
        on conflict do nothing;
        get diagnostics n_req = row_count; n_rates := n_rates + n_req; n_req := 0;
      end if;
      update private.fx_fetches set done_at = now() where id = f.id;
    else
      update private.fx_fetches set done_at = now(), error = left(coalesce(res.error_msg, res.content, 'status ' || res.status_code), 300) where id = f.id;
    end if;
  end loop;

  for c in
    select p.currency, min(p.purchase_date) d1, max(p.purchase_date) d2
      from public.purchases p where p.currency is not null and p.fx_rate is null and p.fx_total is not null
     group by 1
  loop
    if exists (select 1 from private.fx_fetches x where x.currency = c.currency and (x.done_at is null or x.requested_at > now() - interval '30 minutes')) then continue; end if;
    if not exists (select 1 from public.purchases p where p.currency = c.currency and p.fx_rate is null and p.fx_total is not null
                    and not exists (select 1 from private.fx_rate_on(p.currency, p.purchase_date))) then continue; end if;
    insert into private.fx_fetches (id, currency, from_day, to_day)
    values (net.http_get('https://api.frankfurter.dev/v1/' || (c.d1 - 7)::text || '..' || c.d2::text || '?base=' || c.currency || '&symbols=INR'), c.currency, c.d1 - 7, c.d2);
    n_req := n_req + 1;
  end loop;

  for pid in select p.id from public.purchases p where p.currency is not null and p.fx_rate is null and p.fx_total is not null limit 2000 loop
    if private.fx_convert(pid) then n_conv := n_conv + 1; end if;
  end loop;
  return jsonb_build_object('rates', n_rates, 'requests', n_req, 'converted', n_conv);
end $$;

select cron.schedule('fx-rates', '*/10 * * * *', 'select private.fx_tick() where exists (select 1 from public.purchases where currency is not null and fx_rate is null and fx_total is not null) or exists (select 1 from private.fx_fetches where done_at is null)');
