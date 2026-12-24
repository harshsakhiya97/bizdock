-- Creators and brand deals (OnO Creators): the creator list, a brand deal's details and creators on top of the
-- existing orders (bookings of a Brand Deals business), and payment entries the accountant approves.
-- Only new tables and functions; pages show only in workspaces that have them.

create table public.creators (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  name text not null check (length(trim(name)) > 0),
  page_url text,
  category text,
  followers bigint not null default 0 check (followers >= 0),
  avg_views bigint not null default 0 check (avg_views >= 0),
  engagement numeric(5,2) not null default 0 check (engagement >= 0 and engagement <= 100),
  rating numeric(2,1) check (rating is null or (rating >= 0 and rating <= 5)),
  phone text,
  email text,
  -- private insights the creator shares
  men_pct numeric(4,1) check (men_pct is null or (men_pct >= 0 and men_pct <= 100)),
  age_group text,
  age_pct numeric(4,1) check (age_pct is null or (age_pct >= 0 and age_pct <= 100)),
  top_cities text,
  monthly_reach bigint check (monthly_reach is null or monthly_reach >= 0),
  insights_on date,
  notes text,
  is_active boolean not null default true,
  created_by uuid references public.tenant_members(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index creators_tenant on public.creators (tenant_id, name);
create trigger creators_set_updated_at before update on public.creators for each row execute function public.set_updated_at();

-- a brand deal = an order (public.bookings) of a Brand Deals business, plus these details
create table public.brand_deals (
  booking_id uuid primary key references public.bookings(id) on delete cascade,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  brand_name text not null check (length(trim(brand_name)) > 0),
  agency text,
  category text,
  campaign text,
  gst_rate numeric(5,2) not null default 18,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index brand_deals_tenant on public.brand_deals (tenant_id);
create trigger brand_deals_set_updated_at before update on public.brand_deals for each row execute function public.set_updated_at();

create table public.brand_deal_creators (
  booking_id uuid not null references public.brand_deals(booking_id) on delete cascade,
  creator_id uuid not null references public.creators(id) on delete restrict,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  primary key (booking_id, creator_id)
);
create index brand_deal_creators_creator on public.brand_deal_creators (creator_id);
create index brand_deal_creators_tenant on public.brand_deal_creators (tenant_id);

create table public.brand_deal_payments (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  booking_id uuid not null references public.brand_deals(booking_id) on delete cascade,
  kind text not null check (kind in ('deal', 'gst')),
  amount numeric(14,2) not null check (amount > 0),
  paid_on date not null default current_date,
  payment_mode_id uuid references public.payment_modes(id) on delete set null,
  reference text,
  proof_path text,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  reason text,
  added_by uuid references public.tenant_members(id) on delete set null,
  decided_by uuid references public.tenant_members(id) on delete set null,
  decided_at timestamptz,
  invoice_payment_id uuid references public.invoice_payments(id) on delete set null,
  created_at timestamptz not null default now()
);
create index brand_deal_payments_booking on public.brand_deal_payments (booking_id);
create index brand_deal_payments_tenant on public.brand_deal_payments (tenant_id, status);

-- ---------- access ----------
alter table public.creators enable row level security;
alter table public.brand_deals enable row level security;
alter table public.brand_deal_creators enable row level security;
alter table public.brand_deal_payments enable row level security;

create policy "creators: read" on public.creators for select to authenticated
  using (private.has_permission(tenant_id, 'creators', 'view') or private.has_permission(tenant_id, 'bookings', 'view'));
create policy "creators: insert" on public.creators for insert to authenticated
  with check (private.has_permission(tenant_id, 'creators', 'add'));
create policy "creators: update" on public.creators for update to authenticated
  using (private.has_permission(tenant_id, 'creators', 'edit')) with check (private.has_permission(tenant_id, 'creators', 'edit'));
create policy "creators: delete" on public.creators for delete to authenticated
  using (private.has_permission(tenant_id, 'creators', 'delete'));

-- deals are written only by the functions below; people read the ones whose order (or lead) they can see
create policy "brand_deals: read" on public.brand_deals for select to authenticated
  using (exists (select 1 from public.bookings b where b.id = booking_id));
create policy "brand_deal_creators: read" on public.brand_deal_creators for select to authenticated
  using (exists (select 1 from public.bookings b where b.id = booking_id));
create policy "brand_deal_payments: read" on public.brand_deal_payments for select to authenticated
  using (exists (select 1 from public.bookings b where b.id = booking_id));

revoke all on public.creators, public.brand_deals, public.brand_deal_creators, public.brand_deal_payments from anon, authenticated;
grant select, insert, update, delete on public.creators to authenticated;
grant select on public.brand_deals, public.brand_deal_creators, public.brand_deal_payments to authenticated;
grant all on public.creators, public.brand_deals, public.brand_deal_creators, public.brand_deal_payments to service_role;

-- ---------- add / edit a deal ----------
create function public.brand_deal_save(p jsonb)
returns uuid language plpgsql security definer set search_path to '' as $function$
declare
  v_id  uuid := nullif(p->>'id', '')::uuid;
  bk    public.bookings;
  l     public.leads;
  me    uuid;
  amt   numeric := round(coalesce(nullif(p->>'amount', '')::numeric, 0), 2);
  brand text := trim(coalesce(p->>'brand_name', ''));
  camp  text := nullif(trim(coalesce(p->>'campaign', '')), '');
  won   date := coalesce(nullif(p->>'won_on', '')::date, (now() at time zone 'Asia/Kolkata')::date);
  own   uuid;
  item  text;
  got   numeric;
  isnew boolean := v_id is null;
begin
  if brand = '' then raise exception 'Enter the brand.'; end if;
  if amt <= 0 then raise exception 'Enter the deal value.'; end if;

  if isnew then
    select * into l from public.leads where id = nullif(p->>'lead_id', '')::uuid;
    if l.id is null or not private.lead_visible(l.id) then raise exception 'Pick the lead this deal is for.'; end if;
    if not private.has_permission(l.tenant_id, 'bookings', 'add') then raise exception 'You don’t have permission to add deals.'; end if;
    if not private.can_access_business(l.business_id) then raise exception 'You don’t work in this lead’s business.'; end if;
    if not exists (select 1 from public.businesses b where b.id = l.business_id and b.type = 'BRAND-DEALS') then
      raise exception 'This lead is in a business without brand deals.';
    end if;
    bk.tenant_id := l.tenant_id;
  else
    select * into bk from public.bookings where id = v_id for update;
    if bk.id is null or not private.can_see_booking(bk.id) or not exists (select 1 from public.brand_deals where booking_id = v_id) then
      raise exception 'Deal not found.';
    end if;
    if not private.has_permission(bk.tenant_id, 'bookings', 'edit') then raise exception 'You don’t have permission to edit deals.'; end if;
    select coalesce(sum(amount), 0) into got from public.brand_deal_payments where booking_id = v_id and kind = 'deal' and status = 'approved';
    if amt < got - 0.01 then raise exception 'More than this is already received on the deal (%).', to_char(got, 'FM₹99,99,99,990'); end if;
  end if;

  me := private.my_member_id(bk.tenant_id);
  select id into own from public.tenant_members where id = nullif(p->>'owner_id', '')::uuid and tenant_id = bk.tenant_id;
  item := 'Influencer marketing · ' || coalesce(camp, brand);

  if isnew then
    v_id := gen_random_uuid();
    insert into public.bookings (id, tenant_id, business_id, sub_business_id, lead_id, client_name, phone, purpose, booking_date, start_time, end_time,
                                 amount, status, order_status, owner_id, notes, created_by)
    values (v_id, l.tenant_id, l.business_id, l.sub_business_id, l.id, trim(concat_ws(' ', l.first_name, l.last_name)), nullif(l.phone, ''), item, won,
            time '00:00', time '00:00', amt, 'confirmed', 'active', coalesce(own, l.owner_id, me), nullif(trim(coalesce(p->>'notes', '')), ''), me);
    insert into public.brand_deals (booking_id, tenant_id, brand_name) values (v_id, l.tenant_id, brand);
    insert into public.booking_items (tenant_id, booking_id, name, price, sort_order) values (l.tenant_id, v_id, item, amt, 0);
    -- the lead is won
    update public.leads set temperature = 'closed' where id = l.id and temperature is distinct from 'closed';
    insert into public.lead_activities (tenant_id, lead_id, kind, note, member_id)
    values (l.tenant_id, l.id, 'note', 'Deal won: ' || brand || ' · ' || to_char(amt, 'FM₹99,99,99,990') || ' + GST', me);
  else
    update public.bookings set amount = amt, booking_date = won, purpose = item, owner_id = coalesce(own, owner_id),
                               notes = nullif(trim(coalesce(p->>'notes', '')), '')
     where id = v_id;
    update public.booking_items set name = item, price = amt where booking_id = v_id;
  end if;

  update public.brand_deals
     set brand_name = brand, agency = nullif(trim(coalesce(p->>'agency', '')), ''), category = nullif(trim(coalesce(p->>'category', '')), ''), campaign = camp
   where booking_id = v_id;
  delete from public.brand_deal_creators where booking_id = v_id
     and creator_id not in (select x::uuid from jsonb_array_elements_text(coalesce(p->'creators', '[]'::jsonb)) x);
  insert into public.brand_deal_creators (booking_id, creator_id, tenant_id)
  select v_id, c.id, c.tenant_id from public.creators c
   where c.tenant_id = bk.tenant_id and c.id in (select x::uuid from jsonb_array_elements_text(coalesce(p->'creators', '[]'::jsonb)) x)
  on conflict do nothing;
  return v_id;
end $function$;

-- ---------- people to tell ----------
-- active team members (not support) who have a permission; the Owner always
create function private.members_with(t uuid, p_module text, p_action text)
returns setof uuid language sql stable security definer set search_path to '' as $function$
  select m.id from public.tenant_members m join public.roles ro on ro.id = m.role_id
   where m.tenant_id = t and m.status = 'active' and not m.is_support
     and (ro.level <= 1 or coalesce((coalesce(m.permissions, ro.permissions) -> p_module ->> p_action)::boolean, false))
$function$;

-- ---------- payment entries ----------
create function public.brand_deal_payment_add(p jsonb)
returns uuid language plpgsql security definer set search_path to '' as $function$
declare
  d    public.brand_deals;
  bk   public.bookings;
  me   uuid;
  k    text := coalesce(p->>'kind', 'deal');
  amt  numeric := round(coalesce(nullif(p->>'amount', '')::numeric, 0), 2);
  lim  numeric; used numeric;
  v_id uuid := gen_random_uuid();
  proof text := nullif(trim(coalesce(p->>'proof_path', '')), '');
begin
  select * into d from public.brand_deals where booking_id = nullif(p->>'booking_id', '')::uuid;
  if d.booking_id is null or not private.can_see_booking(d.booking_id) then raise exception 'Deal not found.'; end if;
  select * into bk from public.bookings where id = d.booking_id for update;
  if not (private.has_permission(d.tenant_id, 'bookings', 'add') or private.has_permission(d.tenant_id, 'bookings', 'edit')) then
    raise exception 'You don’t have permission to add payments.';
  end if;
  if bk.status = 'cancelled' then raise exception 'This deal is cancelled.'; end if;
  if k not in ('deal', 'gst') then raise exception 'Pick what the payment is for.'; end if;
  if amt <= 0 then raise exception 'Enter the amount.'; end if;
  if proof is not null and split_part(proof, '/', 1) <> d.tenant_id::text then raise exception 'The proof file isn’t from this workspace.'; end if;
  lim := case when k = 'deal' then bk.amount else round(bk.amount * d.gst_rate / 100, 2) end;
  select coalesce(sum(amount), 0) into used from public.brand_deal_payments where booking_id = d.booking_id and kind = k and status <> 'rejected';
  if used + amt > lim + 0.5 then
    raise exception 'Only % is left to receive for this.', to_char(greatest(lim - used, 0), 'FM₹99,99,99,990');
  end if;
  me := private.my_member_id(d.tenant_id);
  insert into public.brand_deal_payments (id, tenant_id, booking_id, kind, amount, paid_on, payment_mode_id, reference, proof_path, added_by)
  values (v_id, d.tenant_id, d.booking_id, k, amt, coalesce(nullif(p->>'paid_on', '')::date, (now() at time zone 'Asia/Kolkata')::date),
          (select id from public.payment_modes where id = nullif(p->>'mode', '')::uuid and tenant_id = d.tenant_id),
          nullif(trim(coalesce(p->>'reference', '')), ''), proof, me);
  insert into public.notifications (tenant_id, member_id, kind, title, body, link)
  select d.tenant_id, x, 'deal_payment', 'Payment to approve: ' || d.brand_name,
         to_char(amt, 'FM₹99,99,99,990') || case when k = 'gst' then ' (GST)' else '' end, '/payment-approvals'
    from private.members_with(d.tenant_id, 'deal_payments', 'approve') x where x is distinct from me;
  return v_id;
end $function$;

-- take back an entry that isn't approved: the person who added it, or someone who can delete deals
create function public.brand_deal_payment_delete(p_id uuid)
returns void language plpgsql security definer set search_path to '' as $function$
declare y public.brand_deal_payments;
begin
  select * into y from public.brand_deal_payments where id = p_id for update;
  if y.id is null or not private.can_see_booking(y.booking_id) then raise exception 'Payment not found.'; end if;
  if y.status = 'approved' then raise exception 'An approved payment can’t be deleted.'; end if;
  if y.added_by is distinct from private.my_member_id(y.tenant_id) and not private.has_permission(y.tenant_id, 'bookings', 'delete') then
    raise exception 'Only the person who added it can delete this entry.';
  end if;
  delete from public.brand_deal_payments where id = p_id;
end $function$;

-- approve: counts as received; the invoice is made with the next number if there is none. reject: back with a reason.
create function public.brand_deal_payment_decide(p_id uuid, p_ok boolean, p_reason text default null)
returns text language plpgsql security definer set search_path to '' as $function$
declare
  y    public.brand_deal_payments;
  d    public.brand_deals;
  bk   public.bookings;
  l    public.leads;
  me   uuid;
  inv  uuid;
  pay  uuid := gen_random_uuid();
  made boolean := false;
  no_  text;
begin
  select * into y from public.brand_deal_payments where id = p_id for update;
  if y.id is null or not private.can_see_booking(y.booking_id) then raise exception 'Payment not found.'; end if;
  if not private.has_permission(y.tenant_id, 'deal_payments', 'approve') then raise exception 'You don’t have permission to approve payments.'; end if;
  if y.status <> 'pending' then raise exception 'This payment was already checked.'; end if;
  select * into d from public.brand_deals where booking_id = y.booking_id;
  me := private.my_member_id(y.tenant_id);

  if not p_ok then
    if nullif(trim(coalesce(p_reason, '')), '') is null then raise exception 'Write why it is rejected.'; end if;
    update public.brand_deal_payments set status = 'rejected', reason = trim(p_reason), decided_by = me, decided_at = now() where id = p_id;
    if y.added_by is not null and y.added_by is distinct from me then
      insert into public.notifications (tenant_id, member_id, kind, title, body, link)
      values (y.tenant_id, y.added_by, 'deal_payment', 'Payment rejected: ' || d.brand_name, to_char(y.amount, 'FM₹99,99,99,990') || ' · ' || trim(p_reason), '/closed-deals?deal=' || y.booking_id);
    end if;
    return null;
  end if;

  select * into bk from public.bookings where id = y.booking_id for update;
  if bk.status = 'cancelled' then raise exception 'This deal is cancelled.'; end if;
  if bk.invoice_id is null then
    select * into l from public.leads where id = bk.lead_id;
    inv := public.invoice_create(array[bk.id], 'gst', null, d.gst_rate,
             jsonb_build_object('company', coalesce(l.bill_company, d.brand_name), 'address', l.bill_address, 'state', l.bill_state, 'state_code', l.bill_state_code, 'gstin', l.bill_gstin),
             '[]'::jsonb);
    made := true;
  else
    inv := bk.invoice_id;
  end if;
  insert into public.invoice_payments (id, tenant_id, invoice_id, label, amount, due_on, status, paid_on, payment_mode_id, reference, received_by)
  values (pay, y.tenant_id, inv, case when y.kind = 'gst' then 'GST' else 'Deal amount' end, y.amount, y.paid_on, 'paid', y.paid_on, y.payment_mode_id, y.reference, y.added_by);
  update public.brand_deal_payments set status = 'approved', reason = null, decided_by = me, decided_at = now(), invoice_payment_id = pay where id = p_id;
  select invoice_no into no_ from public.invoices where id = inv;
  if y.added_by is not null and y.added_by is distinct from me then
    insert into public.notifications (tenant_id, member_id, kind, title, body, link)
    values (y.tenant_id, y.added_by, 'deal_payment', 'Payment approved: ' || d.brand_name, to_char(y.amount, 'FM₹99,99,99,990') || ' · invoice ' || no_, '/closed-deals?deal=' || y.booking_id);
  end if;
  return case when made then no_ end;
end $function$;

-- ---------- what each creator brought ----------
-- every deal of every creator (whoever closed it), so nobody with a deal shows as "no deal"; a deal's value is shared equally
create function public.creator_deal_rows(p_tenant uuid)
returns table (creator_id uuid, booking_id uuid, brand_name text, campaign text, won_on date, share numeric)
language sql stable security definer set search_path to '' as $function$
  select dc.creator_id, b.id, d.brand_name, d.campaign, b.booking_date,
         round(b.amount / count(*) over (partition by dc.booking_id), 2)
    from public.brand_deal_creators dc
    join public.brand_deals d on d.booking_id = dc.booking_id
    join public.bookings b on b.id = dc.booking_id
   where dc.tenant_id = p_tenant and b.status <> 'cancelled'
     and private.has_permission(p_tenant, 'creators', 'view') and private.can_access_business(b.business_id)
$function$;

-- creators with no deal this month → a notification to the sales team (everyone who sees the creators)
create function private.creators_push(p_tenant uuid, p_except uuid)
returns int language plpgsql security definer set search_path to '' as $function$
declare
  m0 date := date_trunc('month', now() at time zone 'Asia/Kolkata')::date;
  names text; n int; sent int;
begin
  select count(*), string_agg(c.name, ', ' order by c.followers desc) into n, names from public.creators c
   where c.tenant_id = p_tenant and c.is_active
     and not exists (select 1 from public.brand_deal_creators dc join public.bookings b on b.id = dc.booking_id
                      where dc.creator_id = c.id and b.status <> 'cancelled' and b.booking_date >= m0 and b.booking_date < (m0 + interval '1 month')::date);
  if coalesce(n, 0) = 0 then return 0; end if;
  insert into public.notifications (tenant_id, member_id, kind, title, body, link)
  select p_tenant, x, 'creator_deals', n || case when n = 1 then ' creator has' else ' creators have' end || ' no deal this month', 'Push these first: ' || left(names, 400), '/creator-deals'
    from private.members_with(p_tenant, 'creators', 'view') x where x is distinct from p_except;
  get diagnostics sent = row_count;
  return sent;
end $function$;

create function public.creators_notify_sales(p_tenant uuid)
returns int language plpgsql security definer set search_path to '' as $function$
begin
  if not private.has_permission(p_tenant, 'creators', 'view') then raise exception 'You don’t have permission.'; end if;
  return private.creators_push(p_tenant, private.my_member_id(p_tenant));
end $function$;

create function private.creators_push_all()
returns void language plpgsql security definer set search_path to '' as $function$
declare t uuid;
begin
  for t in select distinct c.tenant_id from public.creators c join public.tenants tt on tt.id = c.tenant_id where c.is_active and tt.status = 'active' loop
    perform private.creators_push(t, null);
  end loop;
end $function$;

revoke all on function public.brand_deal_save(jsonb), public.brand_deal_payment_add(jsonb), public.brand_deal_payment_delete(uuid),
  public.brand_deal_payment_decide(uuid, boolean, text), public.creator_deal_rows(uuid), public.creators_notify_sales(uuid) from public, anon;
grant execute on function public.brand_deal_save(jsonb), public.brand_deal_payment_add(jsonb), public.brand_deal_payment_delete(uuid),
  public.brand_deal_payment_decide(uuid, boolean, text), public.creator_deal_rows(uuid), public.creators_notify_sales(uuid) to authenticated, service_role;
revoke all on function private.members_with(uuid, text, text), private.creators_push(uuid, uuid), private.creators_push_all() from public, anon, authenticated;

-- the 12th of every month, 10:00 AM India time
select cron.schedule('creators-no-deal-reminder', '30 4 12 * *', 'select private.creators_push_all()');
