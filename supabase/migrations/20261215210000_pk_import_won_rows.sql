-- One-off (Parikshit Sir, 15 Dec 2026): the entries of the "WON" sheets (TagMango export of 5 Dec 2026) that are not in the CRM,
-- added as ₹0 purchases (the sheet has no amounts). A person not in the CRM gets a lead first. Nothing that is there is added again.
-- Run once on 15 Dec 2026 (928 rows: 265 new leads, 928 purchases). p_rows: [[course, name, phone (10 digits), email, date], ...]
create or replace function private.pk_import_won_rows(p_tenant uuid, p_business uuid, p_rows jsonb)
returns jsonb
language plpgsql security definer set search_path to ''
as $$
declare v_leads int; v_buys int; v_src uuid;
begin
  perform set_config('bizdock.quiet', '1', true);
  select s.id into v_src from public.lead_sources s where s.tenant_id = p_tenant and s.name = 'TagMango' limit 1;
  create temp table if not exists pk_won (course text, nm text, ph text, em text, d date) on commit drop;
  truncate pk_won;
  insert into pk_won
  select distinct on (e->>0, e->>2) e->>0, nullif(trim(e->>1), ''), e->>2, nullif(lower(trim(e->>3)), ''), (e->>4)::date
  from jsonb_array_elements(p_rows) e where length(coalesce(e->>2, '')) = 10;

  with p as (select distinct on (ph) ph, nm, em, d from pk_won order by ph, d),
  ins as (
    insert into public.leads (tenant_id, business_id, first_name, last_name, phone, email, source_id, tags, extra, created_at)
    select p_tenant, p_business, coalesce(nullif(split_part(p.nm, ' ', 1), ''), 'TagMango'), nullif(trim(substr(p.nm, length(split_part(p.nm, ' ', 1)) + 1)), ''),
           p.ph, p.em, v_src, '{}', jsonb_build_object('imported_from', 'WON sheet (TagMango export, 5 Dec 2026)'),
           (p.d + time '11:00') at time zone 'Asia/Kolkata'
    from p
    where not exists (select 1 from public.leads l where l.tenant_id = p_tenant and l.business_id = p_business and not l.is_archived
                        and right(regexp_replace(l.phone, '\D', '', 'g'), 10) = p.ph)
    returning id
  )
  select count(*) into v_leads from ins;

  with w as (
    select w.*, pr.id product_id,
           (select l.id from public.leads l where l.tenant_id = p_tenant and l.business_id = p_business and not l.is_archived
              and right(regexp_replace(l.phone, '\D', '', 'g'), 10) = w.ph order by l.created_at limit 1) lead_id
    from pk_won w
    left join lateral (select x.id from public.products x where x.tenant_id = p_tenant and trim(x.name) = trim(w.course) order by x.created_at limit 1) pr on true
  ),
  ins as (
    insert into public.purchases (tenant_id, business_id, lead_id, product_id, name, price, total_amount, paid_amount, purchase_date, status, notes)
    select p_tenant, p_business, w.lead_id, w.product_id, w.course, 0, 0, 0, w.d, 'active',
           'From the WON sheet (TagMango export, 5 Dec 2026): not on TagMango''s API, no amount in the sheet'
    from w
    where w.lead_id is not null and w.product_id is not null
      and not exists (select 1 from public.purchases x where x.lead_id = w.lead_id and x.product_id = w.product_id)
    returning id
  )
  select count(*) into v_buys from ins;
  return jsonb_build_object('rows', (select count(*) from pk_won), 'new_leads', v_leads, 'new_purchases', v_buys);
end $$;
revoke all on function private.pk_import_won_rows(uuid, uuid, jsonb) from public, anon, authenticated;
