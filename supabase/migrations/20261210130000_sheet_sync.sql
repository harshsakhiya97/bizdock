-- Amiett: Google Sheets that sync into the CRM by themselves (every 30 minutes, edge function sheet-sync).
--   manual_access  "Manual Access of Courses (Responses)": payments by bank / UPI → the student's course purchase, marked Manual
--   inner_circle   "Inner Circle - Payments Tracker": people → Inner Circle subscriptions, the Bank / Amount / Date columns → payments
-- Only adds: a row already synced is never synced twice, nothing is deleted.

create table if not exists public.sheet_syncs (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id),
  kind text not null check (kind in ('manual_access', 'inner_circle')),
  url text not null,
  -- tabs to read as 'name:gid' (inner_circle: the years being tracked); empty = the first tab
  tabs text[] not null default '{}',
  enabled boolean not null default true,
  last_run_at timestamptz,
  last_result jsonb,
  last_error text,
  created_at timestamptz not null default now(),
  unique (tenant_id, kind)
);
alter table public.sheet_syncs enable row level security;
drop policy if exists sheet_syncs_read on public.sheet_syncs;
create policy sheet_syncs_read on public.sheet_syncs for select using (private.is_platform_owner() or private.is_member(tenant_id));

-- the Manual Access rows (made on the first import, 10 Dec 2026): a key per form response
alter table private.manual_sheet_rows add column if not exists row_key text;
alter table private.manual_sheet_rows add column if not exists tenant_id uuid;
alter table private.manual_sheet_rows add column if not exists synced_at timestamptz;
update private.manual_sheet_rows set tenant_id = 'a9bcb05d-64c1-4037-8812-e659303ae35e' where tenant_id is null;
update private.manual_sheet_rows set row_key = to_char(ts, 'YYYY-MM-DD HH24:MI:SS') || '|' || coalesce(lower(email), '') where row_key is null;
create unique index if not exists manual_sheet_rows_key on private.manual_sheet_rows (tenant_id, row_key);

/** a lead by phone (last 9 digits), else email; made when missing */
create or replace function private.sheet_lead(p_tenant uuid, p_name text, p_phone text, p_email text, p_make boolean)
returns uuid language plpgsql security definer set search_path to '' as $$
declare v uuid; d text := right(regexp_replace(coalesce(p_phone, ''), '\D', '', 'g'), 9); e text;
  biz uuid; fn text; ln text;
begin
  if length(d) = 9 then
    select id into v from public.leads where tenant_id = p_tenant
       and (right(regexp_replace(coalesce(phone, ''), '\D', '', 'g'), 9) = d or right(regexp_replace(coalesce(whatsapp, ''), '\D', '', 'g'), 9) = d)
     order by created_at limit 1;
    if v is not null then return v; end if;
  end if;
  foreach e in array string_to_array(lower(coalesce(p_email, '')), '/') loop
    e := trim(e);
    if e like '%@%' then
      select id into v from public.leads where tenant_id = p_tenant and lower(email) = e order by created_at limit 1;
      if v is not null then return v; end if;
    end if;
  end loop;
  if not p_make or coalesce(trim(p_name), '') = '' then return null; end if;
  select id into biz from public.businesses where tenant_id = p_tenant and is_active order by sort_order limit 1;
  fn := split_part(trim(p_name), ' ', 1);
  ln := nullif(trim(substr(trim(p_name), length(fn) + 1)), '');
  insert into public.leads (tenant_id, business_id, first_name, last_name, email, phone)
  values (p_tenant, biz, fn, ln, nullif(trim(split_part(coalesce(p_email, ''), '/', 1)), ''), coalesce(nullif(regexp_replace(coalesce(p_phone, ''), '[^0-9+]', '', 'g'), ''), '-'))
  returning id into v;
  return v;
end $$;

/** Manual Access sheet: new rows in, then every row still waiting is put on a purchase */
create or replace function public.sheet_manual_sync(p_tenant uuid, p_rows jsonb, p_dry boolean default false)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare r jsonb; s record; pt text; v uuid; i int; n_new int := 0; biz uuid; pr record; lbl text := 'Manual (Bank / UPI)';
  res jsonb := '[]'::jsonb; note text; dup int;
begin
  perform set_config('bizdock.quiet', '1', true);
  select id into biz from public.businesses where tenant_id = p_tenant and is_active order by sort_order limit 1;
  for r in select * from jsonb_array_elements(coalesce(p_rows, '[]')) loop
    if not exists (select 1 from private.manual_sheet_rows where tenant_id = p_tenant and row_key = r->>'key') then
      n_new := n_new + 1;
      if not p_dry then
        insert into private.manual_sheet_rows (n, tenant_id, row_key, ts, name, email, phone, course, amt_raw, amt, acc, pats)
        values ((select coalesce(max(n), 0) + 1 from private.manual_sheet_rows), p_tenant, r->>'key', (r->>'ts')::timestamp, r->>'name',
                nullif(lower(r->>'email'), ''), nullif(r->>'phone', ''), r->>'course', r->>'amt_raw', nullif(r->>'amt', '')::numeric, r->>'acc',
                array(select jsonb_array_elements_text(coalesce(r->'pats', '[]'))));
      else
        res := res || jsonb_build_object('row', r->>'key', 'name', r->>'name', 'course', r->>'course', 'amt', r->>'amt', 'do', 'new row');
      end if;
    end if;
  end loop;
  if p_dry then return jsonb_build_object('new', n_new, 'rows', res); end if;

  for s in select * from private.manual_sheet_rows where tenant_id = p_tenant and (match_note is null or match_note = 'waiting') order by n loop
    note := null; v := null; dup := null;
    if coalesce(s.amt, 0) <= 0 then
      update private.manual_sheet_rows set match_note = 'zero_skip', synced_at = now() where n = s.n; continue;
    end if;
    if s.lead_id is null then
      s.lead_id := private.sheet_lead(p_tenant, s.name, s.phone, s.email, true);
      update private.manual_sheet_rows set lead_id = s.lead_id where n = s.n;
    end if;
    if cardinality(s.pats) = 0 then
      update private.manual_sheet_rows set match_note = 'no_course', synced_at = now() where n = s.n; continue;
    end if;
    -- the same payment sent twice on the form
    select x.n into dup from private.manual_sheet_rows x where x.tenant_id = p_tenant and x.n < s.n and x.lead_id = s.lead_id and x.pats[1] = s.pats[1]
       and x.amt = s.amt and x.ts > s.ts - interval '20 days' and x.match_note in ('p1', 'p2', 'p_wide', 'new', 'extra_payment') limit 1;
    if dup is not null then
      update private.manual_sheet_rows set match_note = 'duplicate_of_' || dup, synced_at = now() where n = s.n; continue;
    end if;
    -- a balance / instalment (or more Inner Circle money): added to the purchase already paid
    if s.course ~* '(balance|rest|left|differ|remaining)' or s.pats[1] = 'Inner Circle' then
      select p.id into v from public.purchases p where p.lead_id = s.lead_id and p.name ~ s.pats[1] and p.purchase_date between s.ts::date - 365 and s.ts::date + 7
         and (p.total_amount > 0 or exists (select 1 from private.manual_sheet_rows x where x.purchase_id = p.id))
       order by p.purchase_date desc limit 1;
      if v is not null then
        update public.purchases set price = price + s.amt, total_amount = total_amount + s.amt,
               notes = concat_ws(' · ', nullif(notes, ''), 'Part paid by bank / UPI (Manual Access sheet)') where id = v;
        insert into public.purchase_payments (tenant_id, purchase_id, label, amount, paid_on, status, note)
        values (p_tenant, v, lbl, s.amt, s.ts::date, 'paid', 'Manual Access sheet · ' || s.course);
        update private.manual_sheet_rows set purchase_id = v, match_note = 'extra_payment', synced_at = now() where n = s.n; continue;
      end if;
    end if;
    -- the course given on TagMango for ₹0 (coupon / by hand): the payment goes on it
    i := 0;
    foreach pt in array s.pats loop
      i := i + 1;
      select p.id into v from public.purchases p where p.lead_id = s.lead_id and p.total_amount = 0 and p.name ~ pt and p.name not ilike '%community%'
         and p.purchase_date between s.ts::date - 7 and s.ts::date + 45
         and not exists (select 1 from private.manual_sheet_rows x where x.purchase_id = p.id)
       order by abs(p.purchase_date - s.ts::date) limit 1;
      exit when v is not null;
    end loop;
    if v is not null then
      update public.purchases set price = s.amt, gst_amount = 0, total_amount = s.amt, pay_source = 'manual',
             notes = concat_ws(' · ', nullif(notes, ''), 'Paid by bank / UPI (Manual Access sheet)') where id = v;
      insert into public.purchase_payments (tenant_id, purchase_id, label, amount, paid_on, status, note)
      values (p_tenant, v, lbl, s.amt, s.ts::date, 'paid', 'Manual Access sheet · ' || s.course);
      update public.subscriptions set amount = s.amt where purchase_id = v;
      update private.manual_sheet_rows set purchase_id = v, match_note = 'p' || i, synced_at = now() where n = s.n; continue;
    end if;
    -- already paid on TagMango
    select p.id into v from public.purchases p where p.lead_id = s.lead_id and p.total_amount > 0 and p.pay_source is null and p.name ~ s.pats[1]
       and p.purchase_date between s.ts::date - 7 and s.ts::date + 45 limit 1;
    if v is not null then
      update private.manual_sheet_rows set purchase_id = v, match_note = 'paid_on_tagmango', synced_at = now() where n = s.n; continue;
    end if;
    -- not on TagMango yet: wait 2 days for the access to be given, then add the purchase here
    if s.ts > (now() at time zone 'Asia/Kolkata') - interval '2 days' then
      update private.manual_sheet_rows set match_note = 'waiting' where n = s.n; continue;
    end if;
    select id, name into pr from public.products where tenant_id = p_tenant and name ~ s.pats[1] order by created_at desc limit 1;
    insert into public.purchases (tenant_id, business_id, lead_id, product_id, name, price, gst_amount, total_amount, purchase_date, status, notes, pay_source, purchased_at)
    values (p_tenant, biz, s.lead_id, pr.id, coalesce(pr.name, left(s.course, 200)), s.amt, 0, s.amt, s.ts::date, 'active',
            'Paid by bank / UPI (Manual Access sheet) · ' || s.course, 'manual', s.ts at time zone 'Asia/Kolkata')
    returning id into v;
    insert into public.purchase_payments (tenant_id, purchase_id, label, amount, paid_on, status, note)
    values (p_tenant, v, lbl, s.amt, s.ts::date, 'paid', 'Manual Access sheet · ' || s.course);
    update private.manual_sheet_rows set purchase_id = v, product_id = pr.id, match_note = 'new', synced_at = now() where n = s.n;
  end loop;
  return jsonb_build_object('new_rows', n_new,
    'waiting', (select count(*) from private.manual_sheet_rows where tenant_id = p_tenant and match_note = 'waiting'),
    'synced_now', (select count(*) from private.manual_sheet_rows where tenant_id = p_tenant and synced_at > now() - interval '1 minute'));
end $$;

/** Inner Circle sheet: each person's subscription (by enrolment date) and the payments in the Bank / Amount / Date columns */
create or replace function public.sheet_ic_sync(p_tenant uuid, p_rows jsonb, p_dry boolean default false)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare r jsonb; p jsonb; plan uuid; v_lead uuid; v_sub uuid; d_start date; d_end date; amt numeric; paid numeric; pay_on date; pay_amt numeric;
  n_subs int := 0; n_pays int := 0; n_leads int := 0; res jsonb := '[]'::jsonb; mk boolean;
begin
  perform set_config('bizdock.quiet', '1', true);
  select id into plan from public.subscription_plans where tenant_id = p_tenant and name ilike 'Inner Circle%' order by created_at limit 1;
  if plan is null then return jsonb_build_object('error', 'No Inner Circle plan'); end if;
  for r in select * from jsonb_array_elements(coalesce(p_rows, '[]')) loop
    d_start := nullif(r->>'start', '')::date;
    if d_start is null then continue; end if;
    d_end := coalesce(nullif(r->>'renewal', '')::date - 1, (d_start + interval '12 months')::date - 1);
    if d_end < d_start then d_end := (d_start + interval '12 months')::date - 1; end if;
    paid := coalesce(nullif(r->>'paid', '')::numeric, 0);
    amt := coalesce(nullif(nullif(r->>'payable', '')::numeric, 0), paid);
    v_lead := private.sheet_lead(p_tenant, r->>'name', r->>'phone', r->>'email', false);
    if v_lead is null then
      if amt <= 0 and jsonb_array_length(coalesce(r->'pays', '[]')) = 0 then continue; end if;
      if p_dry then res := res || jsonb_build_object('name', r->>'name', 'do', 'new lead + subscription'); continue; end if;
      v_lead := private.sheet_lead(p_tenant, r->>'name', r->>'phone', r->>'email', true);
      n_leads := n_leads + 1;
    end if;
    -- this person's Inner Circle subscription for these dates (any that overlaps them, the closest start first)
    v_sub := null;
    select id into v_sub from public.subscriptions where lead_id = v_lead and plan_id = plan and start_date <= d_end and end_date >= d_start
     order by abs(start_date - d_start), created_at limit 1;
    if v_sub is null then
      -- nothing payable and nothing paid: no subscription
      if amt <= 0 and jsonb_array_length(coalesce(r->'pays', '[]')) = 0 then continue; end if;
      if p_dry then res := res || jsonb_build_object('name', r->>'name', 'do', 'new subscription', 'start', d_start, 'amount', amt); continue; end if;
      insert into public.subscriptions (tenant_id, lead_id, plan_id, start_date, end_date, amount, source, note)
      values (p_tenant, v_lead, plan, d_start, d_end, amt, 'import',
              'IC sheet ' || coalesce(r->>'tab', '') || coalesce(': ' || nullif(trim(r->>'remark'), ''), ''))
      returning id into v_sub;
      n_subs := n_subs + 1;
    end if;
    -- payments (the same amount on the same day on any of this person's Inner Circle subscriptions = already in)
    for p in select * from jsonb_array_elements(coalesce(r->'pays', '[]')) loop
      pay_amt := nullif(p->>'amount', '')::numeric;
      if coalesce(pay_amt, 0) <= 0 then continue; end if;
      pay_on := nullif(p->>'date', '')::date;
      -- already in: that much paid that day on this person's Inner Circle subscriptions (an amount may have been split between two)
      if (select coalesce(sum(x.amount), 0) from public.subscription_payments x join public.subscriptions su on su.id = x.subscription_id
           where su.lead_id = v_lead and su.plan_id = plan and x.paid_on is not distinct from pay_on) >= pay_amt then continue; end if;
      if p_dry then res := res || jsonb_build_object('name', r->>'name', 'do', 'new payment', 'amount', pay_amt, 'on', pay_on); continue; end if;
      insert into public.subscription_payments (tenant_id, subscription_id, amount, paid_on, mode, note)
      values (p_tenant, v_sub, pay_amt, pay_on, nullif(trim(p->>'bank'), ''), 'From the Inner Circle sheet');
      n_pays := n_pays + 1;
    end loop;
    -- paid, but no payment columns filled: one payment of what was paid, on the enrolment date
    mk := jsonb_array_length(coalesce(r->'pays', '[]')) = 0 and paid > 0
          and not exists (select 1 from public.subscription_payments where subscription_id = v_sub);
    if mk then
      if p_dry then res := res || jsonb_build_object('name', r->>'name', 'do', 'payment (Paid Till Date)', 'amount', paid); continue; end if;
      insert into public.subscription_payments (tenant_id, subscription_id, amount, paid_on, mode, note)
      values (p_tenant, v_sub, paid, d_start, null, 'From the Inner Circle sheet (no payment date in the sheet: enrolment date)');
      n_pays := n_pays + 1;
    end if;
  end loop;
  if p_dry then return jsonb_build_object('would', res); end if;
  return jsonb_build_object('leads', n_leads, 'subscriptions', n_subs, 'payments', n_pays);
end $$;

revoke all on function public.sheet_manual_sync(uuid, jsonb, boolean) from public, anon, authenticated;
revoke all on function public.sheet_ic_sync(uuid, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.sheet_manual_sync(uuid, jsonb, boolean) to service_role;
grant execute on function public.sheet_ic_sync(uuid, jsonb, boolean) to service_role;

-- the links (10 Dec 2026)
insert into public.sheet_syncs (tenant_id, kind, url, tabs) values
  ('a9bcb05d-64c1-4037-8812-e659303ae35e', 'manual_access', 'https://docs.google.com/spreadsheets/d/1N1-E328nLhkAsfs3JEY3uYKlkXJaFAlYlHiBOqymwFg/edit', '{}'),
  ('a9bcb05d-64c1-4037-8812-e659303ae35e', 'inner_circle', 'https://docs.google.com/spreadsheets/d/1quB068gDkUGWy7PMFff-I6nf9wqgaMCDZjRksBUdap4/edit', '{2026:0,2027:5116073}')
on conflict (tenant_id, kind) do update set url = excluded.url, tabs = excluded.tabs;

-- every 30 minutes
create or replace function private.kick_sheet_sync() returns void language sql security definer set search_path to '' as $$
  select net.http_post(
    url := 'https://tnnjudehqalkgglzkfik.supabase.co/functions/v1/sheet-sync',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', public.workflow_cron_secret()),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  );
$$;
select cron.unschedule('sheet-sync') where exists (select 1 from cron.job where jobname = 'sheet-sync');
select cron.schedule('sheet-sync', '*/30 * * * *', $$select private.kick_sheet_sync() where exists (select 1 from public.sheet_syncs where enabled)$$);
