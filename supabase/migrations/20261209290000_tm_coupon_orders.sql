-- TagMango ₹0 orders (100% coupon): TagMango's transactions list leaves them out, so they're read from each
-- student's own subscriptions (tagmango function, coupon pass) and saved here as ₹0 purchases.

-- which TagMango people still miss a paid service (price above ₹0) in the CRM; free services (Community) are left out
create or replace function public.tagmango_coupon_missing(p_tenant uuid, p_pairs jsonb)
returns setof text language sql stable security definer set search_path = '' as $$
  select distinct x->>'uid'
    from jsonb_array_elements(coalesce(p_pairs, '[]')) x
    join public.products pr on pr.tenant_id = p_tenant and pr.source = 'tagmango' and pr.external_ref = x->>'mango'
         and coalesce((pr.tm_meta->>'price')::numeric, pr.price, 0) > 0
    left join public.leads l on l.tenant_id = p_tenant and l.extra->>'tagmango_id' = x->>'uid'
   where l.id is null
      or not exists (select 1 from public.purchases p where p.lead_id = l.id and p.product_id = pr.id and p.status = 'active')
$$;

-- r: { customer: {_id, name, email, phone, dialCode, country}, mango_id, mango_title, order_id, coupon, discount, at }
create or replace function public.tagmango_import_coupon(p_tenant uuid, p_rows jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_biz uuid; v_src uuid; r jsonb; l record; v_course uuid; v_ref text; v_at timestamptz;
  n_rows int := 0; n_leads int := 0; n_purchases int := 0; n_skipped int := 0;
begin
  perform set_config('bizdock.quiet', '1', true);
  select id into v_biz from public.businesses where tenant_id = p_tenant and is_active order by sort_order limit 1;
  if v_biz is null then raise exception 'This workspace has no business to add enquiries to.'; end if;
  select id into v_src from public.lead_sources where tenant_id = p_tenant and name = 'TagMango' limit 1;
  for r in select * from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) loop
    n_rows := n_rows + 1;
    v_at := coalesce(nullif(r->>'at', '')::timestamptz, now());
    select * into l from private.tm_lead(p_tenant, v_biz, v_src, r->'customer', r->'customer'->>'dialCode', v_at, true);
    if l.lead_id is null then n_skipped := n_skipped + 1; continue; end if;
    if l.created then n_leads := n_leads + 1; end if;
    v_course := private.tm_course(p_tenant, v_biz, r->>'mango_id', r->>'mango_title', null);
    v_ref := 'tagmango:' || (r->>'order_id');
    if exists (select 1 from public.purchases where tenant_id = p_tenant and external_ref = v_ref) then continue; end if;
    if exists (select 1 from public.purchases where tenant_id = p_tenant and lead_id = l.lead_id and product_id = v_course and status = 'active') then continue; end if;
    insert into public.purchases (tenant_id, business_id, lead_id, product_id, name, price, gst_amount, total_amount, paid_amount, purchase_date, status, notes, external_ref, purchased_at, tm_order_id)
    values (p_tenant, v_biz, l.lead_id, v_course, left(coalesce(r->>'mango_title', 'TagMango course'), 200), 0, 0, 0, 0,
            (v_at at time zone 'Asia/Kolkata')::date, 'active',
            concat_ws(' · ', 'TagMango order ' || (r->>'order_id'), 'Coupon (100% off)' || coalesce(' ' || nullif(r->>'coupon', ''), ''),
                      case when coalesce((r->>'discount')::numeric, 0) > 0 then 'worth ₹' || to_char(round((r->>'discount')::numeric), 'FM99,99,999') end),
            v_ref, v_at, r->>'order_id');
    n_purchases := n_purchases + 1;
  end loop;
  return jsonb_build_object('rows', n_rows, 'new_people', n_leads, 'new_purchases', n_purchases, 'skipped', n_skipped);
end $$;

revoke all on function public.tagmango_coupon_missing(uuid, jsonb) from public, anon, authenticated;
revoke all on function public.tagmango_import_coupon(uuid, jsonb) from public, anon, authenticated;

-- free services everyone gets with a purchase (Dr Amiett Kumar- Community, ₹0, no order on TagMango):
-- saved as a ₹0 purchase "Included free on TagMango", dated with the person's first purchase (else when they joined the CRM)
-- r: { customer: {_id, name, email, phone, dialCode, country}, mango_id, mango_title }
create or replace function public.tagmango_import_free_services(p_tenant uuid, p_rows jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_biz uuid; v_src uuid; r jsonb; l record; v_course uuid; v_ref text; v_at timestamptz;
  n_rows int := 0; n_leads int := 0; n_purchases int := 0; n_skipped int := 0;
begin
  perform set_config('bizdock.quiet', '1', true);
  select id into v_biz from public.businesses where tenant_id = p_tenant and is_active order by sort_order limit 1;
  if v_biz is null then raise exception 'This workspace has no business to add enquiries to.'; end if;
  select id into v_src from public.lead_sources where tenant_id = p_tenant and name = 'TagMango' limit 1;
  for r in select * from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) loop
    n_rows := n_rows + 1;
    -- only services that are free on TagMango
    select id into v_course from public.products
     where tenant_id = p_tenant and source = 'tagmango' and external_ref = r->>'mango_id' and coalesce((tm_meta->>'price')::numeric, price, 0) = 0;
    if v_course is null then n_skipped := n_skipped + 1; continue; end if;
    v_ref := 'tagmango-free:' || (r->'customer'->>'_id') || ':' || (r->>'mango_id');
    if exists (select 1 from public.purchases where tenant_id = p_tenant and external_ref = v_ref) then continue; end if;
    select * into l from private.tm_lead(p_tenant, v_biz, v_src, r->'customer', r->'customer'->>'dialCode', null, false);
    if l.lead_id is null then n_skipped := n_skipped + 1; continue; end if;
    if l.created then n_leads := n_leads + 1; end if;
    if exists (select 1 from public.purchases where tenant_id = p_tenant and lead_id = l.lead_id and product_id = v_course and status = 'active') then continue; end if;
    select coalesce((select min(coalesce(p.purchased_at, p.created_at)) from public.purchases p where p.lead_id = l.lead_id and p.total_amount > 0),
                    (select le.created_at from public.leads le where le.id = l.lead_id), now()) - interval '1 second' into v_at;  -- just before the course it came with
    insert into public.purchases (tenant_id, business_id, lead_id, product_id, name, price, gst_amount, total_amount, paid_amount, purchase_date, status, notes, external_ref, purchased_at)
    values (p_tenant, v_biz, l.lead_id, v_course, left(coalesce(r->>'mango_title', 'TagMango course'), 200), 0, 0, 0, 0,
            (v_at at time zone 'Asia/Kolkata')::date, 'active', 'Included free on TagMango', v_ref, v_at);
    n_purchases := n_purchases + 1;
  end loop;
  return jsonb_build_object('rows', n_rows, 'new_people', n_leads, 'new_purchases', n_purchases, 'skipped', n_skipped);
end $$;
revoke all on function public.tagmango_import_free_services(uuid, jsonb) from public, anon, authenticated;

-- access revoked on TagMango: the person no longer has the service there (not active, expired or given by hand),
-- the CRM purchase stays (money was paid) and is marked "Revoked on TagMango"; cleared again if access comes back
alter table public.purchases add column if not exists tm_revoked_at timestamptz;

-- p_pairs: [{uid, ph, em, mango}] — everyone on TagMango with each service they hold; p_at: when that list was read
create or replace function public.tagmango_mark_revoked(p_tenant uuid, p_pairs jsonb, p_at timestamptz default now())
returns jsonb language plpgsql security definer set search_path = '' as $$
declare n_rev int; n_back int;
begin
  create temp table if not exists _tm_has (uid text, ph text, em text, mango text) on commit drop;
  truncate _tm_has;
  insert into _tm_has
  select x->>'uid', right(regexp_replace(coalesce(x->>'ph', ''), '\D', '', 'g'), 10), lower(nullif(x->>'em', '')), x->>'mango'
    from jsonb_array_elements(coalesce(p_pairs, '[]')) x;
  if (select count(*) from _tm_has) < 1000 then return jsonb_build_object('skipped', 'list too small'); end if;
  create temp table if not exists _tm_c on commit drop as
  select p.id, pr.external_ref mango, l.extra->>'tagmango_id' uid, right(regexp_replace(coalesce(l.phone, ''), '\D', '', 'g'), 10) ph, lower(l.email) em, p.tm_revoked_at
    from public.purchases p join public.products pr on pr.id = p.product_id and pr.source = 'tagmango'
    join public.leads l on l.id = p.lead_id
   where p.tenant_id = p_tenant and p.status = 'active' and l.extra ? 'tagmango_id' and p.created_at < p_at - interval '1 hour';
  create temp table if not exists _tm_ok on commit drop as
  select c.id from _tm_c c join _tm_has s on s.mango = c.mango and s.uid = c.uid
  union select c.id from _tm_c c join _tm_has s on s.mango = c.mango and c.ph <> '' and s.ph = c.ph
  union select c.id from _tm_c c join _tm_has s on s.mango = c.mango and s.em = c.em;
  update public.purchases p set tm_revoked_at = p_at
   where p.id in (select id from _tm_c where tm_revoked_at is null) and p.id not in (select id from _tm_ok);
  get diagnostics n_rev = row_count;
  update public.purchases p set tm_revoked_at = null
   where p.id in (select id from _tm_c where tm_revoked_at is not null) and p.id in (select id from _tm_ok);
  get diagnostics n_back = row_count;
  drop table if exists _tm_c; drop table if exists _tm_ok;
  return jsonb_build_object('revoked', n_rev, 'back', n_back);
end $$;
revoke all on function public.tagmango_mark_revoked(uuid, jsonb, timestamptz) from public, anon, authenticated;
-- revoked on TagMango: the student isn't counted / listed in course reports, and the linked subscription is cancelled
-- with the reason 'Revoked on TagMango' (shown as Revoked; reopened if TagMango gives the access back)
do $$ declare d text; begin
  -- course reports: students and new students leave out revoked purchases (purchases and revenue unchanged)
  d := pg_get_functiondef('public.course_report(uuid,date,date)'::regprocedure);
  d := replace(d, 'select x.product_id, x.lead_id, x.total_amount, x.purchase_date, x.refund_amount, x.status, t.first_date',
                  'select x.product_id, x.lead_id, x.total_amount, x.purchase_date, x.refund_amount, x.status, t.first_date, x.tm_revoked_at');
  d := replace(d, 'count(distinct lead_id) filter (where status = ''active'') students',
                  'count(distinct lead_id) filter (where status = ''active'' and tm_revoked_at is null) students');
  d := replace(d, 'count(distinct lead_id) filter (where status = ''active'' and purchase_date = first_date) new_students',
                  'count(distinct lead_id) filter (where status = ''active'' and tm_revoked_at is null and purchase_date = first_date) new_students');
  execute d;
  -- the students list behind a course / group
  d := pg_get_functiondef('public.course_group_people(uuid,text,text,text,integer,integer,date,date,uuid)'::regprocedure);
  d := replace(d, 'where pu.tenant_id = p_tenant and pu.status = ''active'' and coalesce(pu.access_kind, ''course'') = ''course''',
                  'where pu.tenant_id = p_tenant and pu.status = ''active'' and pu.tm_revoked_at is null and coalesce(pu.access_kind, ''course'') = ''course''');
  execute d;
  -- group / course cards: students leave out revoked (revenue unchanged)
  d := pg_get_functiondef('private.course_set_counts(uuid,uuid[],date,date)'::regprocedure);
  d := replace(d, 'select pu.lead_id, pu.total_amount, pu.purchase_date from public.purchases pu',
                  'select pu.lead_id, pu.total_amount, pu.purchase_date, pu.tm_revoked_at from public.purchases pu');
  d := replace(d, 'select (select count(distinct lead_id)::int from s),',
                  'select (select count(distinct lead_id)::int from s where tm_revoked_at is null),');
  execute d;
  -- subscriptions list: status 'revoked'
  d := pg_get_functiondef('public.subscriptions_list(uuid)'::regprocedure);
  d := replace(d, 'case when s.cancelled_at is not null then ''cancelled''',
                  'case when s.cancelled_at is not null and s.cancel_reason = ''Revoked on TagMango'' then ''revoked''
              when s.cancelled_at is not null then ''cancelled''');
  execute d;
  -- the revoked pass also closes / reopens the subscription of that purchase
  d := pg_get_functiondef('public.tagmango_mark_revoked(uuid,jsonb,timestamptz)'::regprocedure);
  d := replace(d, '  drop table if exists _tm_c; drop table if exists _tm_ok;',
'  update public.subscriptions s set cancelled_at = p.tm_revoked_at, cancel_reason = ''Revoked on TagMango''
    from public.purchases p
   where p.id = s.purchase_id and s.tenant_id = p_tenant and p.tm_revoked_at is not null and s.cancelled_at is null;
  update public.subscriptions s set cancelled_at = null, cancel_reason = null
    from public.purchases p
   where p.id = s.purchase_id and s.tenant_id = p_tenant and p.tm_revoked_at is null and s.cancel_reason = ''Revoked on TagMango'';
  drop table if exists _tm_c; drop table if exists _tm_ok;');
  execute d;
end $$;

-- the ones already marked today
update public.subscriptions s set cancelled_at = p.tm_revoked_at, cancel_reason = 'Revoked on TagMango'
  from public.purchases p
 where p.id = s.purchase_id and p.tm_revoked_at is not null and s.cancelled_at is null;

-- revoked check: also matches a phone saved with / without the country code on another TagMango account
create or replace function public.tagmango_mark_revoked(p_tenant uuid, p_pairs jsonb, p_at timestamptz default now())
returns jsonb language plpgsql security definer set search_path = '' as $$
declare n_rev int; n_back int;
begin
  create temp table if not exists _tm_has (uid text, ph text, em text, mango text) on commit drop;
  truncate _tm_has;
  insert into _tm_has
  select x->>'uid', regexp_replace(coalesce(x->>'ph', ''), '\D', '', 'g'), lower(nullif(x->>'em', '')), x->>'mango'
    from jsonb_array_elements(coalesce(p_pairs, '[]')) x;
  if (select count(*) from _tm_has) < 1000 then return jsonb_build_object('skipped', 'list too small'); end if;
  create temp table if not exists _tm_c on commit drop as
  select p.id, pr.external_ref mango, l.extra->>'tagmango_id' uid, regexp_replace(coalesce(l.phone, ''), '\D', '', 'g') ph, lower(l.email) em, p.tm_revoked_at
    from public.purchases p join public.products pr on pr.id = p.product_id and pr.source = 'tagmango'
    join public.leads l on l.id = p.lead_id
   where p.tenant_id = p_tenant and p.status = 'active' and l.extra ? 'tagmango_id' and p.created_at < p_at - interval '1 hour';
  create temp table if not exists _tm_ok on commit drop as
  select c.id from _tm_c c join _tm_has s on s.mango = c.mango and s.uid = c.uid
  union select c.id from _tm_c c join _tm_has s on s.mango = c.mango and length(c.ph) >= 10 and right(s.ph, 10) = right(c.ph, 10)
  union select c.id from _tm_c c join _tm_has s on s.mango = c.mango and s.em = c.em;
  -- the few left: a shorter phone on the other side (saved without the country code), 8+ digits
  insert into _tm_ok
  select distinct c.id from _tm_c c join _tm_has s on s.mango = c.mango
   where c.id not in (select id from _tm_ok) and length(s.ph) >= 8 and length(c.ph) >= 8
     and (c.ph like '%' || s.ph or s.ph like '%' || c.ph);
  update public.purchases p set tm_revoked_at = p_at
   where p.id in (select id from _tm_c where tm_revoked_at is null) and p.id not in (select id from _tm_ok);
  get diagnostics n_rev = row_count;
  update public.purchases p set tm_revoked_at = null
   where p.id in (select id from _tm_c where tm_revoked_at is not null) and p.id in (select id from _tm_ok);
  get diagnostics n_back = row_count;
  update public.subscriptions s set cancelled_at = p.tm_revoked_at, cancel_reason = 'Revoked on TagMango'
    from public.purchases p
   where p.id = s.purchase_id and s.tenant_id = p_tenant and p.tm_revoked_at is not null and s.cancelled_at is null;
  update public.subscriptions s set cancelled_at = null, cancel_reason = null
    from public.purchases p
   where p.id = s.purchase_id and s.tenant_id = p_tenant and p.tm_revoked_at is null and s.cancel_reason = 'Revoked on TagMango';
  drop table if exists _tm_c; drop table if exists _tm_ok;
  return jsonb_build_object('revoked', n_rev, 'back', n_back);
end $$;
