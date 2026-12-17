-- TagMango access given by hand on the dashboard (manualactive / manualexpired): no payment order, so the transactions
-- pull never saw it. Saved as a ₹0 course purchase ("Given on TagMango"), once per person and course.
-- The tagmango edge function fetches them every 6 hours. Applied live 30 Nov 2026.
do $m$
declare d text;
begin
  select pg_get_functiondef(p.oid) into d from pg_proc p join pg_namespace s on s.oid=p.pronamespace where s.nspname='public' and p.proname='tagmango_import';
  if position('''manual''' in d) = 0 then
    d := replace(d, $a$    elsif p_kind = 'tx' then$a$, $a$    elsif p_kind = 'manual' then
      -- r: { customer: {_id, name, email, phone, dialCode, country}, mango_id, mango_title, status, at, expired_at }
      select * into l from private.tm_lead(p_tenant, v_biz, v_src, r->'customer', r->'customer'->>'dialCode', null, true);
      if l.lead_id is null then n_skipped := n_skipped + 1; continue; end if;
      if l.created then n_leads := n_leads + 1; end if;
      v_course := private.tm_course(p_tenant, v_biz, r->>'mango_id', r->>'mango_title', null);
      v_ref := 'tagmango-manual:' || (r->'customer'->>'_id') || ':' || (r->>'mango_id');
      v_at := coalesce(nullif(r->>'at', '')::timestamptz, now());
      v_day := (v_at at time zone 'Asia/Kolkata')::date;
      if exists (select 1 from public.purchases where tenant_id = p_tenant and external_ref = v_ref) then
        update public.purchases
           set notes = case when r->>'status' = 'manualexpired'
                            then 'Given on TagMango · access ended' || coalesce(' ' || to_char((nullif(r->>'expired_at', '')::timestamptz) at time zone 'Asia/Kolkata', 'DD Mon YYYY'), '')
                            else 'Given on TagMango · access active' end
         where tenant_id = p_tenant and external_ref = v_ref;
      elsif not exists (select 1 from public.purchases where tenant_id = p_tenant and lead_id = l.lead_id and product_id = v_course and status = 'active') then
        insert into public.purchases (tenant_id, business_id, lead_id, product_id, name, price, gst_amount, total_amount, purchase_date, status, notes, external_ref, purchased_at)
        values (p_tenant, v_biz, l.lead_id, v_course, left(coalesce(r->>'mango_title', 'TagMango course'), 200), 0, 0, 0, v_day, 'active',
                case when r->>'status' = 'manualexpired'
                     then 'Given on TagMango · access ended' || coalesce(' ' || to_char((nullif(r->>'expired_at', '')::timestamptz) at time zone 'Asia/Kolkata', 'DD Mon YYYY'), '')
                     else 'Given on TagMango · access active' end,
                v_ref, v_at);
        n_purchases := n_purchases + 1;
      end if;
    elsif p_kind = 'tx' then$a$);
    if position('''manual''' in d) = 0 then raise exception 'tx branch not found'; end if;
    execute d;
  end if;
end $m$;

create or replace function public.tagmango_manual_missing(p_tenant uuid, p_pairs jsonb)
returns setof text language sql stable security definer set search_path = '' as $$
  select distinct x->>'uid'
    from jsonb_array_elements(coalesce(p_pairs, '[]')) x
    left join public.leads l on l.tenant_id = p_tenant and l.extra->>'tagmango_id' = x->>'uid'
    left join public.products pr on pr.tenant_id = p_tenant and pr.source = 'tagmango' and pr.external_ref = x->>'mango'
   where l.id is null or pr.id is null
      or not exists (select 1 from public.purchases p where p.lead_id = l.id and p.product_id = pr.id and p.status = 'active')
$$;
revoke execute on function public.tagmango_manual_missing(uuid, jsonb) from public, anon, authenticated;
