-- A course attached in the CRM (paid offline / Razorpay) is also ordered on TagMango (the tagmango function's 'push':
-- create / find the user, then an external subscription with transactionId crm-<purchase id>), so the student sees it
-- in their TagMango panel. The purchase keeps how that went.
alter table public.purchases add column if not exists tm_status text;          -- null | sending | sent | failed
alter table public.purchases add column if not exists tm_error text;
alter table public.purchases add column if not exists tm_user_id text;
alter table public.purchases add column if not exists tm_subscription_id text;
alter table public.purchases add column if not exists tm_order_id text;
alter table public.purchases add column if not exists tm_pushed_at timestamptz;
create index if not exists purchases_tm_order on public.purchases (tenant_id, tm_order_id) where tm_order_id is not null;

-- the sync: a TagMango transaction for an order the CRM created ('crm-<purchase id>' in it, or its order id saved)
-- is that same purchase, not a new one
do $mig$
declare d text := pg_get_functiondef('public.tagmango_import(uuid,text,jsonb)'::regprocedure);
  old text := 'select id into v_pur from public.purchases where tenant_id = p_tenant and external_ref = v_ref;';
  new text := 'select id into v_pur from public.purchases where tenant_id = p_tenant and external_ref = v_ref;
        if v_pur is null then
          select id into v_pur from public.purchases
           where tenant_id = p_tenant
             and (tm_order_id = (r->>''id'') or id::text = substring(r::text from ''crm-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})''))
           limit 1;
          if v_pur is not null then
            update public.purchases set external_ref = v_ref, tm_order_id = coalesce(tm_order_id, r->>''id''), tm_status = ''sent'', tm_error = null where id = v_pur;
          end if;
        end if;';
begin
  if position('tm_order_id' in d) > 0 then return; end if;
  if position(old in d) = 0 then raise exception 'tagmango_import: purchase lookup not found'; end if;
  execute replace(d, old, new);
end $mig$;
