-- Expense Tracker and GST Reconciliation (GSTR-2B). Only adds: columns, tables, a bucket and functions.
--
-- Expenses (existing table, existing rows unchanged):
--   period      one_time / monthly (full amount in the payment month) or quarterly / yearly (spread evenly over 3 / 12
--               months from the payment month; the last month takes the rounding)
--   splits      [{business_id, pct}] how much of it each business carries (empty: business_id, 100%)
--   outside     paid, but not this business's cost (kept out of every expense total and the P&L; still cash outflow)
--   is_draft    uploaded in bulk, waiting for review (counts nowhere until approved)
--   deleted_at  soft delete (Recycle bin, can be restored)
--   invoice_*   invoice number, date, GST bill tick, supplier GSTIN, GST break-up, the file in storage
--   ai_*        what the AI invoice reader suggested (never written into the expense until someone verifies it)
-- GSTR-2B: each financial year's Excel from the GST portal, one row per supplier invoice (re-importing updates, never
-- duplicates), matched to expenses by the invoice number (and supplier GSTIN); ITC status set by people (the CA).

alter table public.expenses
  add column if not exists period text not null default 'one_time',
  add column if not exists splits jsonb not null default '[]'::jsonb,
  add column if not exists outside boolean not null default false,
  add column if not exists is_draft boolean not null default false,
  add column if not exists vendor text,
  add column if not exists payment_mode text,
  add column if not exists invoice_no text,
  add column if not exists invoice_date date,
  add column if not exists is_gst boolean not null default false,
  add column if not exists supplier_gstin text,
  add column if not exists taxable_value numeric,
  add column if not exists igst numeric,
  add column if not exists cgst numeric,
  add column if not exists sgst numeric,
  add column if not exists cess numeric,
  add column if not exists invoice_total numeric,
  add column if not exists invoice_path text,
  add column if not exists invoice_file_name text,
  add column if not exists ai_status text,
  add column if not exists ai_data jsonb,
  add column if not exists ai_error text,
  add column if not exists updated_by uuid references public.tenant_members(id) on delete set null,
  add column if not exists deleted_at timestamptz,
  add column if not exists deleted_by uuid references public.tenant_members(id) on delete set null;
do $$ begin
  alter table public.expenses add constraint expenses_period_check check (period in ('one_time', 'monthly', 'quarterly', 'yearly'));
exception when duplicate_object then null; end $$;
-- invoice number without spaces / dashes / slashes / case, for matching
create or replace function private.invoice_key(s text) returns text language sql immutable set search_path = '' as $$
  select nullif(upper(regexp_replace(coalesce(s, ''), '[^A-Za-z0-9]', '', 'g')), '')
$$;
create index if not exists expenses_invoice_key on public.expenses (tenant_id, private.invoice_key(invoice_no)) where invoice_no is not null;

-- expense categories, per workspace (add / rename / switch off; old expenses keep their text)
create table if not exists public.expense_categories (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  name text not null,
  is_active boolean not null default true,
  sort_order int not null default 0,
  created_at timestamptz not null default now()
);
create unique index if not exists expense_categories_name on public.expense_categories (tenant_id, lower(name));
alter table public.expense_categories enable row level security;
drop policy if exists "expense_categories: read" on public.expense_categories;
create policy "expense_categories: read" on public.expense_categories for select using (private.is_member(tenant_id) or private.is_platform_owner());
drop policy if exists "expense_categories: write" on public.expense_categories;
create policy "expense_categories: write" on public.expense_categories for all
  using (private.has_permission(tenant_id, 'expenses', 'edit')) with check (private.has_permission(tenant_id, 'expenses', 'edit'));
grant select, insert, update, delete on public.expense_categories to authenticated;

-- the default categories for Dr. Amiett Kumar's workspace
insert into public.expense_categories (tenant_id, name, sort_order)
select 'a9bcb05d-64c1-4037-8812-e659303ae35e'::uuid, c.name, c.n
  from unnest(array['Salary', 'Rent', 'Software & Tools', 'Zoom', 'WhatsApp', 'Internet & Phone', 'Freelancer', 'Video Editing',
                    'Office Expenses', 'Travel', 'Electricity', 'Taxes & Fees', 'Other']) with ordinality c(name, n)
on conflict do nothing;

-- invoice files: <tenant>/<expense or upload id>/<file>
insert into storage.buckets (id, name, public, file_size_limit) values ('expense-invoices', 'expense-invoices', false, 20971520) on conflict (id) do nothing;
drop policy if exists "expense-invoices: read" on storage.objects;
create policy "expense-invoices: read" on storage.objects for select to authenticated
  using (bucket_id = 'expense-invoices' and (private.has_permission(((storage.foldername(name))[1])::uuid, 'expenses', 'view')
                                             or private.has_permission(((storage.foldername(name))[1])::uuid, 'gst_reconciliation', 'view')));
drop policy if exists "expense-invoices: insert" on storage.objects;
create policy "expense-invoices: insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'expense-invoices' and (private.has_permission(((storage.foldername(name))[1])::uuid, 'expenses', 'edit')
                                                  or private.has_permission(((storage.foldername(name))[1])::uuid, 'gst_reconciliation', 'edit')));

-- each expense's cost per business per month (what the P&L and the owner dashboard count): not deleted, not a draft,
-- not outside; quarterly / yearly spread from the payment month, split by the business percentages
create or replace function private.expense_lines(p_tenant uuid)
returns table (expense_id uuid, bid uuid, month date, amt numeric, category text)
language sql stable security definer set search_path = '' as $$
  select e.id,
         coalesce(nullif(s.v ->> 'business_id', '')::uuid, e.business_id),
         (date_trunc('month', e.spent_on) + make_interval(months => k))::date,
         (case when k = nn.n - 1 then e.amount - round(e.amount / nn.n, 2) * (nn.n - 1) else round(e.amount / nn.n, 2) end)
           * coalesce(nullif(s.v ->> 'pct', '')::numeric, 100) / 100,
         e.category
    from public.expenses e
    cross join lateral (select case e.period when 'quarterly' then 3 when 'yearly' then 12 else 1 end n) nn
    cross join lateral generate_series(0, nn.n - 1) k
    cross join lateral jsonb_array_elements(case when jsonb_typeof(e.splits) = 'array' and jsonb_array_length(e.splits) > 0 then e.splits else '[null]'::jsonb end) s(v)
   where e.tenant_id = p_tenant and e.deleted_at is null and not e.is_draft and not e.outside
$$;
revoke all on function private.expense_lines(uuid) from public, anon, authenticated;

-- revenue and ad spend per month and business (same money as the owner dashboard), for the Expense Tracker's P&L
create or replace function public.expense_pnl(p_tenant uuid, p_from date, p_to date)
returns table (month date, bid uuid, revenue numeric, ad_spend numeric)
language sql stable security definer set search_path = '' as $$
  with ok as (select 1 where private.has_permission(p_tenant, 'expenses', 'view') or private.is_owner_view(p_tenant)),
  b as (select p_from f, p_to t, (p_from::timestamp at time zone 'Asia/Kolkata') d0, ((p_to + 1)::timestamp at time zone 'Asia/Kolkata') d1 from ok),
  rev as (
    select i.business_id bid, ip.paid_on as day, ip.amount::numeric amt
      from public.invoice_payments ip join public.invoices i on i.id = ip.invoice_id, b
     where ip.tenant_id = p_tenant and ip.status = 'paid' and ip.paid_on between b.f and b.t
    union all
    select l.business_id, (r.paid_at at time zone 'Asia/Kolkata')::date, (r.amount - coalesce(r.amount_refunded, 0))::numeric
      from public.razorpay_payments r left join public.leads l on l.id = r.lead_id, b
     where r.tenant_id = p_tenant and r.captured and r.invoice_id is null and r.paid_at >= b.d0 and r.paid_at < b.d1
    union all
    select pu.business_id, pp.paid_on, (pp.amount - coalesce(pu.refund_amount, 0))::numeric
      from public.purchase_payments pp join public.purchases pu on pu.id = pp.purchase_id, b
     where pp.tenant_id = p_tenant and pp.status = 'paid' and pp.paid_on between b.f and b.t
       and (pu.external_ref like 'tagmango:%' or pu.pay_source = 'manual') and pu.tm_revoked_at is null
    union all
    select so.business_id, so.paid_on, so.amount::numeric from b, private.sub_own_payments(p_tenant, b.f, b.t) so
  ),
  spend as (
    select fn.business_id bid, mi.day, (mi.spend * (1 + coalesce(a.gst_rate, 18) / 100))::numeric amt
      from public.meta_insights mi
      join public.meta_ad_accounts a on a.id = mi.account_id
      left join lateral (select l.funnel_id from public.funnel_ad_links l
                          where l.tenant_id = mi.tenant_id and l.campaign_id = mi.campaign_id and (l.adset_id is null or l.adset_id = mi.adset_id)
                          order by l.adset_id nulls last limit 1) lk on true
      left join public.funnels fn on fn.id = lk.funnel_id, b
     where mi.tenant_id = p_tenant and mi.day between b.f and b.t
    union all
    select fn.business_id, gi.day, (gi.spend * (1 + coalesce(a.gst_rate, 18) / 100))::numeric
      from public.google_insights gi
      join public.google_ad_accounts a on a.id = gi.account_id
      left join lateral (select l.funnel_id from public.funnel_google_links l where l.tenant_id = gi.tenant_id and l.campaign_id = gi.campaign_id limit 1) lk on true
      left join public.funnels fn on fn.id = lk.funnel_id, b
     where gi.tenant_id = p_tenant and gi.level = 'campaign' and gi.day between b.f and b.t
  ),
  allr as (
    select date_trunc('month', day)::date m, bid, amt r, 0::numeric s from rev
    union all select date_trunc('month', day)::date, bid, 0, amt from spend
  )
  select m, bid, sum(r), sum(s) from allr group by m, bid
$$;
revoke all on function public.expense_pnl(uuid, date, date) from public, anon;
grant execute on function public.expense_pnl(uuid, date, date) to authenticated;

-- ---------- GSTR-2B ----------
create table if not exists public.gst2b_imports (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  fy text not null,
  label text,
  file_name text,
  recipient_gstin text,
  rows int not null default 0,
  added int not null default 0,
  updated int not null default 0,
  created_by uuid references public.tenant_members(id) on delete set null,
  created_at timestamptz not null default now()
);
create table if not exists public.gst2b_invoices (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  fy text not null,
  import_id uuid references public.gst2b_imports(id) on delete set null,
  recipient_gstin text,
  supplier_gstin text not null default '',
  supplier_name text,
  doc_type text not null default 'Invoice',
  invoice_no text not null,
  invoice_key text not null,
  invoice_date date,
  invoice_type text,
  invoice_value numeric,
  place_of_supply text,
  reverse_charge text,
  taxable numeric,
  igst numeric,
  cgst numeric,
  sgst numeric,
  cess numeric,
  itc_available text,
  itc_reason text,
  return_period text,
  raw jsonb,
  expense_id uuid references public.expenses(id) on delete set null,
  match_status text not null default 'unmatched' check (match_status in ('matched', 'unmatched', 'partial', 'amount_mismatch', 'duplicate_suspected')),
  match_manual boolean not null default false,
  match_note text,
  matched_by uuid references public.tenant_members(id) on delete set null,
  matched_at timestamptz,
  itc_status text not null default 'pending' check (itc_status in ('pending', 'potential', 'ineligible', 'verified')),
  itc_note text,
  itc_by uuid references public.tenant_members(id) on delete set null,
  itc_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists gst2b_invoices_key on public.gst2b_invoices (tenant_id, fy, supplier_gstin, doc_type, invoice_key);
create index if not exists gst2b_invoices_expense on public.gst2b_invoices (expense_id);
alter table public.gst2b_imports enable row level security;
alter table public.gst2b_invoices enable row level security;
drop policy if exists "gst2b_imports: read" on public.gst2b_imports;
create policy "gst2b_imports: read" on public.gst2b_imports for select using (private.has_permission(tenant_id, 'gst_reconciliation', 'view'));
drop policy if exists "gst2b_invoices: read" on public.gst2b_invoices;
create policy "gst2b_invoices: read" on public.gst2b_invoices for select using (private.has_permission(tenant_id, 'gst_reconciliation', 'view'));
drop policy if exists "gst2b_invoices: update" on public.gst2b_invoices;
create policy "gst2b_invoices: update" on public.gst2b_invoices for update
  using (private.has_permission(tenant_id, 'gst_reconciliation', 'edit')) with check (private.has_permission(tenant_id, 'gst_reconciliation', 'edit'));
grant select on public.gst2b_imports to authenticated;
grant select, update on public.gst2b_invoices to authenticated;
create trigger gst2b_invoices_set_updated_at before update on public.gst2b_invoices for each row execute function public.set_updated_at();

/** one GSTR-2B row's status against the expenses (an expense already linked to another row doesn't count) */
create or replace function private.gst2b_match_one(p_row uuid)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare g public.gst2b_invoices; n_exact int; n_any int; v_exp uuid; v_total numeric;
begin
  select * into g from public.gst2b_invoices where id = p_row;
  if g.id is null or g.match_manual then return; end if;
  -- the same invoice number, the same supplier GSTIN (or none written on the expense)
  select count(*), min(e.id::text)::uuid into n_exact, v_exp
    from public.expenses e
   where e.tenant_id = g.tenant_id and e.deleted_at is null and not e.is_draft
     and private.invoice_key(e.invoice_no) = g.invoice_key
     and (coalesce(e.supplier_gstin, '') = '' or upper(trim(e.supplier_gstin)) = g.supplier_gstin)
     and not exists (select 1 from public.gst2b_invoices o where o.expense_id = e.id and o.id <> g.id);
  if n_exact = 1 then
    select coalesce(e.invoice_total, e.amount) into v_total from public.expenses e where e.id = v_exp;
    update public.gst2b_invoices set expense_id = v_exp, matched_at = now(), matched_by = null,
      match_status = case when g.invoice_value is not null and abs(coalesce(v_total, 0) - g.invoice_value) > 1 then 'amount_mismatch' else 'matched' end,
      match_note = case when g.invoice_value is not null and abs(coalesce(v_total, 0) - g.invoice_value) > 1
                        then 'Expense ₹' || coalesce(v_total, 0) || ' vs GSTR-2B ₹' || g.invoice_value else null end
     where id = g.id;
    return;
  end if;
  if n_exact > 1 then
    update public.gst2b_invoices set expense_id = null, match_status = 'duplicate_suspected', match_note = n_exact || ' expenses have this invoice number: pick one' where id = g.id;
    return;
  end if;
  -- the invoice number is there, but under another supplier GSTIN
  select count(*) into n_any from public.expenses e
   where e.tenant_id = g.tenant_id and e.deleted_at is null and not e.is_draft and private.invoice_key(e.invoice_no) = g.invoice_key;
  update public.gst2b_invoices set expense_id = null,
    match_status = case when n_any > 0 then 'partial' else 'unmatched' end,
    match_note = case when n_any > 0 then 'An expense has this invoice number with another supplier GSTIN: check and link it' else null end
   where id = g.id;
end $$;
revoke all on function private.gst2b_match_one(uuid) from public, anon, authenticated;

/** match every row not linked by hand (after an import, or when expenses change) */
create or replace function public.gst2b_match(p_tenant uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare r record;
begin
  if not (private.has_permission(p_tenant, 'gst_reconciliation', 'view') or private.has_permission(p_tenant, 'expenses', 'edit')) then raise exception 'Not allowed'; end if;
  for r in select id from public.gst2b_invoices where tenant_id = p_tenant and not match_manual loop
    perform private.gst2b_match_one(r.id);
  end loop;
  return (select jsonb_object_agg(match_status, n) from (select match_status, count(*) n from public.gst2b_invoices where tenant_id = p_tenant group by 1) x);
end $$;
revoke all on function public.gst2b_match(uuid) from public, anon;
grant execute on function public.gst2b_match(uuid) to authenticated;

/** import a GSTR-2B Excel's rows for a financial year: new rows added, rows already there updated (their link and
 *  ITC status kept), nothing deleted; then matched */
create or replace function public.gst2b_import(p_tenant uuid, p_fy text, p_label text, p_file text, p_recipient text, p_rows jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' set statement_timeout to '120s' as $$
declare v_imp uuid; v_member uuid; x jsonb; v_key text; v_id uuid; n_add int := 0; n_upd int := 0; n_skip int := 0; v_new boolean;
begin
  if not private.has_permission(p_tenant, 'gst_reconciliation', 'edit') then raise exception 'You can''t upload GSTR-2B files.'; end if;
  if coalesce(p_fy, '') !~ '^\d{4}-\d{2}$' then raise exception 'Pick the financial year.'; end if;
  select m.id into v_member from public.tenant_members m where m.tenant_id = p_tenant and m.user_id = auth.uid() limit 1;
  insert into public.gst2b_imports (tenant_id, fy, label, file_name, recipient_gstin, rows, created_by)
  values (p_tenant, p_fy, nullif(trim(coalesce(p_label, '')), ''), p_file, nullif(upper(trim(coalesce(p_recipient, ''))), ''), jsonb_array_length(p_rows), v_member)
  returning id into v_imp;
  for x in select * from jsonb_array_elements(p_rows) loop
    v_key := private.invoice_key(x ->> 'invoice_no');
    if v_key is null then n_skip := n_skip + 1; continue; end if;
    insert into public.gst2b_invoices as g (tenant_id, fy, import_id, recipient_gstin, supplier_gstin, supplier_name, doc_type, invoice_no, invoice_key,
      invoice_date, invoice_type, invoice_value, place_of_supply, reverse_charge, taxable, igst, cgst, sgst, cess, itc_available, itc_reason, return_period, raw)
    values (p_tenant, p_fy, v_imp, nullif(upper(trim(coalesce(p_recipient, ''))), ''), upper(trim(coalesce(x ->> 'supplier_gstin', ''))), x ->> 'supplier_name',
      coalesce(nullif(x ->> 'doc_type', ''), 'Invoice'), trim(x ->> 'invoice_no'), v_key, nullif(x ->> 'invoice_date', '')::date, x ->> 'invoice_type',
      nullif(x ->> 'invoice_value', '')::numeric, x ->> 'place_of_supply', x ->> 'reverse_charge', nullif(x ->> 'taxable', '')::numeric,
      nullif(x ->> 'igst', '')::numeric, nullif(x ->> 'cgst', '')::numeric, nullif(x ->> 'sgst', '')::numeric, nullif(x ->> 'cess', '')::numeric,
      x ->> 'itc_available', x ->> 'itc_reason', x ->> 'return_period', x -> 'raw')
    on conflict (tenant_id, fy, supplier_gstin, doc_type, invoice_key) do update set
      import_id = excluded.import_id, supplier_name = excluded.supplier_name, invoice_no = excluded.invoice_no, invoice_date = excluded.invoice_date,
      invoice_type = excluded.invoice_type, invoice_value = excluded.invoice_value, place_of_supply = excluded.place_of_supply,
      reverse_charge = excluded.reverse_charge, taxable = excluded.taxable, igst = excluded.igst, cgst = excluded.cgst, sgst = excluded.sgst,
      cess = excluded.cess, itc_available = excluded.itc_available, itc_reason = excluded.itc_reason, return_period = excluded.return_period,
      raw = excluded.raw, recipient_gstin = coalesce(excluded.recipient_gstin, g.recipient_gstin)
    returning id, (xmax = 0) into v_id, v_new;
    if v_new then n_add := n_add + 1; else n_upd := n_upd + 1; end if;
  end loop;
  update public.gst2b_imports set added = n_add, updated = n_upd where id = v_imp;
  perform public.gst2b_match(p_tenant);
  return jsonb_build_object('added', n_add, 'updated', n_upd, 'skipped', n_skip);
end $$;
revoke all on function public.gst2b_import(uuid, text, text, text, text, jsonb) from public, anon;
grant execute on function public.gst2b_import(uuid, text, text, text, text, jsonb) to authenticated;

/** link a GSTR-2B row to an expense by hand (null: unlink); 'auto' puts it back on automatic matching */
create or replace function public.gst2b_link(p_row uuid, p_expense uuid, p_auto boolean default false)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare g public.gst2b_invoices; v_member uuid; v_total numeric;
begin
  select * into g from public.gst2b_invoices where id = p_row;
  if g.id is null then raise exception 'This row doesn''t exist any more.'; end if;
  if not private.has_permission(g.tenant_id, 'gst_reconciliation', 'edit') then raise exception 'You can''t change matches.'; end if;
  select m.id into v_member from public.tenant_members m where m.tenant_id = g.tenant_id and m.user_id = auth.uid() limit 1;
  if p_auto then
    update public.gst2b_invoices set match_manual = false where id = p_row;
    perform private.gst2b_match_one(p_row);
    return;
  end if;
  if p_expense is not null then
    if not exists (select 1 from public.expenses e where e.id = p_expense and e.tenant_id = g.tenant_id and e.deleted_at is null) then raise exception 'That expense doesn''t exist.'; end if;
    if exists (select 1 from public.gst2b_invoices o where o.expense_id = p_expense and o.id <> p_row) then raise exception 'That expense is already linked to another GSTR-2B invoice.'; end if;
    select coalesce(e.invoice_total, e.amount) into v_total from public.expenses e where e.id = p_expense;
  end if;
  update public.gst2b_invoices set expense_id = p_expense, match_manual = true, matched_by = v_member, matched_at = now(),
    match_status = case when p_expense is null then 'unmatched'
                        when g.invoice_value is not null and abs(coalesce(v_total, 0) - g.invoice_value) > 1 then 'amount_mismatch' else 'matched' end,
    match_note = case when p_expense is null then 'Unlinked by hand'
                      when g.invoice_value is not null and abs(coalesce(v_total, 0) - g.invoice_value) > 1 then 'Expense ₹' || coalesce(v_total, 0) || ' vs GSTR-2B ₹' || g.invoice_value
                      else 'Linked by hand' end
   where id = p_row;
end $$;
revoke all on function public.gst2b_link(uuid, uuid, boolean) from public, anon;
grant execute on function public.gst2b_link(uuid, uuid, boolean) to authenticated;

-- an expense saved, changed or deleted: the GSTR-2B rows it could match are checked again
create or replace function private.expenses_rematch() returns trigger language plpgsql security definer set search_path = '' as $$
declare r record; v_tenant uuid; v_id uuid; k_new text; k_old text;
begin
  if tg_op = 'DELETE' then
    v_tenant := old.tenant_id; v_id := old.id; k_old := private.invoice_key(old.invoice_no);
  else
    v_tenant := new.tenant_id; v_id := new.id; k_new := private.invoice_key(new.invoice_no);
    if tg_op = 'UPDATE' then k_old := private.invoice_key(old.invoice_no); end if;
  end if;
  if not exists (select 1 from public.gst2b_invoices g where g.tenant_id = v_tenant) then return null; end if;
  for r in select g.id from public.gst2b_invoices g
            where g.tenant_id = v_tenant and not g.match_manual
              and (g.expense_id = v_id or g.invoice_key = k_new or g.invoice_key = k_old) loop
    perform private.gst2b_match_one(r.id);
  end loop;
  return null;
end $$;
drop trigger if exists expenses_rematch on public.expenses;
create trigger expenses_rematch after insert or update of invoice_no, supplier_gstin, amount, invoice_total, deleted_at, is_draft or delete
  on public.expenses for each row execute function private.expenses_rematch();

-- the owner dashboard leaves out what isn't this business's cost: deleted, draft (bulk upload) and outside expenses
do $$
declare d text;
begin
  select pg_get_functiondef('public.owner_dashboard(uuid, date, date, uuid)'::regprocedure) into d;
  if position('from public.expenses e, b where e.tenant_id = p_tenant and e.spent_on between b.pf and b.t' in d) > 0 then
    execute replace(d, 'from public.expenses e, b where e.tenant_id = p_tenant and e.spent_on between b.pf and b.t',
      'from public.expenses e, b where e.tenant_id = p_tenant and e.spent_on between b.pf and b.t and e.deleted_at is null and not e.is_draft and not e.outside');
  end if;
end $$;
