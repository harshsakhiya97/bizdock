-- Dollar / euro TagMango orders: the rupee amount is TagMango's own (its exchange rate at payment), read from the student's
-- subscriptions (orders: exchangeRate, inr.afterConvenienceAmount, inr.gstAmount) instead of our day rate.
alter table public.purchases add column if not exists fx_source text;   -- 'tagmango' = TagMango's rupee amount and rate
alter table public.purchases add column if not exists fx_checked_at timestamptz;   -- last looked up on TagMango (not found: tried again after 7 days)

-- our day-rate conversion leaves TagMango-rated purchases alone
create or replace function private.fx_convert(p_pur uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare p record; k record; v_total numeric; v_gst numeric; v_refund numeric;
begin
  select * into p from public.purchases where id = p_pur;
  if p.id is null or p.currency is null or upper(p.currency) = 'INR' or p.fx_total is null then return false; end if;
  if p.fx_source = 'tagmango' then
    -- only a refund still needs rupees, at TagMango's rate
    if coalesce(p.fx_refund, 0) > 0 and p.fx_rate is not null then
      update public.purchases set refund_amount = round(p.fx_refund * p.fx_rate, 2)
       where id = p_pur and refund_amount is distinct from round(p.fx_refund * p.fx_rate, 2);
    end if;
    return true;
  end if;
  select * into k from private.fx_rate_on(p.currency, p.purchase_date);
  if k.inr is null then return false; end if;
  v_total := round(p.fx_total * k.inr, 2);
  v_gst := round(coalesce(p.fx_gst, 0) * k.inr, 2);
  v_refund := case when coalesce(p.fx_refund, 0) > 0 then round(p.fx_refund * k.inr, 2) else p.refund_amount end;
  update public.purchases set total_amount = v_total, gst_amount = v_gst, price = greatest(v_total - v_gst, 0), refund_amount = v_refund,
         fx_rate = k.inr, fx_rate_day = k.day
   where id = p_pur
     and (total_amount, gst_amount, refund_amount, fx_rate, fx_rate_day) is distinct from (v_total, v_gst, v_refund, k.inr, k.day);
  update public.purchase_payments set amount = v_total
   where purchase_id = p_pur and label = 'TagMango' and note = 'TagMango order ' || substring(p.external_ref from 10) and amount is distinct from v_total;
  return true;
end $$;

-- p_rows: [{order_id, rate, inr_total, inr_gst}] from TagMango; p_checked: the orders looked up; returns how many purchases were set
create or replace function public.tagmango_fx_set(p_tenant uuid, p_rows jsonb, p_checked text[] default null)
returns integer language plpgsql security definer set search_path = '' as $$
declare r jsonb; p record; n int := 0; v_total numeric; v_gst numeric; v_rate numeric;
begin
  perform set_config('bizdock.quiet', '1', true);
  for r in select * from jsonb_array_elements(coalesce(p_rows, '[]')) loop
    v_total := nullif(r->>'inr_total', '')::numeric;
    if v_total is null or v_total <= 0 then continue; end if;
    select * into p from public.purchases where tenant_id = p_tenant and external_ref = 'tagmango:' || (r->>'order_id');
    if p.id is null or coalesce(upper(p.currency), 'INR') = 'INR' then continue; end if;
    v_gst := coalesce(nullif(r->>'inr_gst', '')::numeric, 0);
    -- older orders carry no rate: TagMango's rupee amount ÷ what was paid
    v_rate := coalesce(nullif(r->>'rate', '')::numeric, case when coalesce(p.fx_total, 0) > 0 then round(v_total / p.fx_total, 4) end);
    if v_rate is null then continue; end if;
    update public.purchases
       set total_amount = v_total, gst_amount = v_gst, price = greatest(v_total - v_gst, 0),
           fx_rate = v_rate, fx_rate_day = null, fx_source = 'tagmango',
           refund_amount = case when coalesce(fx_refund, 0) > 0 then round(fx_refund * v_rate, 2) else refund_amount end
     where id = p.id;
    update public.purchase_payments set amount = v_total
     where purchase_id = p.id and label = 'TagMango' and note = 'TagMango order ' || (r->>'order_id') and amount is distinct from v_total;
    n := n + 1;
  end loop;
  if p_checked is not null then
    update public.purchases set fx_checked_at = now()
     where tenant_id = p_tenant and external_ref = any (select 'tagmango:' || x from unnest(p_checked) x);
  end if;
  return n;
end $$;
revoke all on function public.tagmango_fx_set(uuid, jsonb, text[]) from public, anon, authenticated;

-- dollar / euro purchases still on our day rate, with the student's TagMango id (the sync picks a few each run)
create or replace function public.tagmango_fx_todo(p_tenant uuid, p_limit integer default 20)
returns table(uid text, order_ids text[]) language sql stable security definer set search_path = '' as $$
  select l.extra->>'tagmango_id', array_agg(substring(p.external_ref from 10))
    from public.purchases p join public.leads l on l.id = p.lead_id
   where p.tenant_id = p_tenant and p.external_ref like 'tagmango:%' and coalesce(upper(p.currency), 'INR') <> 'INR'
     and p.fx_source is null and coalesce(l.extra->>'tagmango_id', '') <> ''
     and (p.fx_checked_at is null or p.fx_checked_at < now() - interval '7 days')
   group by 1 limit p_limit
$$;
revoke all on function public.tagmango_fx_todo(uuid, integer) from public, anon, authenticated;

-- applied once on 9 Dec for Dr. Amiett Kumar's workspace: 3,512 dollar / euro orders set from TagMango (37 not found there: kept on the day rate)
