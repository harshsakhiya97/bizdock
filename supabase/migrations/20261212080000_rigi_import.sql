-- Old platform (Rigi, Feb 2024 – May 2025) import for Dr. Amiett Kumar's workspace.
-- Adds a fourth pay source ('rigi'), staging tables, the loader (rigi_stage, service role only),
-- the apply step (private.rigi_apply) and the 'rigi' kind on Billing → Purchases. Applied 11 Dec 2026.

alter table public.purchases drop constraint purchases_pay_source_check;
alter table public.purchases add constraint purchases_pay_source_check check (pay_source = any (array['tagmango','razorpay','manual','rigi']));

-- a course's platform tags beyond its source (e.g. a TagMango course also sold on Rigi → 'Rigi')
alter table public.products add column if not exists tags text[] not null default '{}';

create table if not exists private.rigi_rows (
  n serial primary key,
  tenant_id uuid not null,
  rid text not null,
  kind text not null,          -- app (paid on Rigi) | list (in a Rigi course list, no payment row)
  day date not null,
  name text, email text, phone text,
  product text not null,
  amt numeric not null default 0,
  earned numeric not null default 0,
  offer text, aff text, note text,
  lead_id uuid, product_id uuid, purchase_id uuid, match_note text,
  unique (tenant_id, rid)
);
create table if not exists private.rigi_people (
  tenant_id uuid not null, i int not null, name text, email text, phone text, lead_id uuid,
  primary key (tenant_id, i)
);
create table if not exists private.rigi_products (
  tenant_id uuid not null, i int not null, rigi_name text not null, name text not null, product_id uuid,
  primary key (tenant_id, i)
);

-- Rigi course → the same course already in the CRM (else a new course is made, source rigi)
create table if not exists private.rigi_course_map (rigi_name text primary key, product_name text not null);
insert into private.rigi_course_map (rigi_name, product_name) values
  ('Batch 10 21 Days Of Manifestation Mastery With Dr Amiett Kumar', 'Batch 10: 21 Days of Manifestation Mastery with Dr Amiett Kumar'),
  ('Batch 11 21 Days Of Manifestation Mastery With Dr Amiett Kumar', 'Batch 11: 21 Days of Manifestation Mastery'),
  ('Batch 2 21 Days Of Manifestation Mastery With Dr Amiett Kumar', '21 Days of Manifestation Mastery Batch 2'),
  ('Law Of Attraction Masterclass 2 0 10 Days To Manifest Anything', 'Law of Attraction Masterclass 2.0: 10 Days to Manifest Anything'),
  ('Law Of Attraction Masterclass 3 0 10 Days To Manifest Anything', 'Law of Attraction Masterclass 3.0 | 10 Days to Manifest Anything'),
  ('The NLP Manifestation Blueprint Reprogram Your Mind To Attract Anything', 'The NLP Manifestation Blueprint: Reprogram Your Mind'),
  ('Advanced Ho Oponopono 5 Days To Heal Manifest', 'Advanced Ho`oponopono: 5 Days to Heal and Manifest'),
  ('The Art Of Money Manifestation 5 Days To Financial Freedom', 'The Art of Money Manifestation: 5 Days to Financial Freedom'),
  ('The Law Of Attraction Course Basics To Advanced', 'The Law of Attraction Course (Basics To Advanced)'),
  ('Peak Performance Mastery 10 X Your Productivity', 'Peak Performance Mastery: 10X Your Productivity'),
  ('3 M Master Mind Manifestors Cohort 1 2025', 'MasterMind Manifestors Cohort 1 (January to March 2025)'),
  ('', 'Custom Payment Link')
on conflict (rigi_name) do update set product_name = excluded.product_name;

-- one-time loader for the Rigi export: only the service role (or the SQL editor) can call it
create or replace function public.rigi_stage(p_tenant uuid, p_products jsonb, p_people text, p_rows text)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare base date := date '2024-01-01';
begin
  insert into private.rigi_products (tenant_id, i, rigi_name, name)
  select p_tenant, (x->>'i')::int, x->>'rigi', x->>'name' from jsonb_array_elements(p_products) x
  on conflict (tenant_id, i) do nothing;

  insert into private.rigi_people (tenant_id, i, name, email, phone)
  select p_tenant, (o - 1)::int, nullif(trim(split_part(l, E'\t', 1)), ''), nullif(trim(split_part(l, E'\t', 2)), ''), nullif(trim(split_part(l, E'\t', 3)), '')
    from regexp_split_to_table(p_people, E'\n') with ordinality t(l, o)
  on conflict (tenant_id, i) do nothing;

  insert into private.rigi_rows (tenant_id, rid, kind, day, name, email, phone, product, amt, note)
  select p_tenant, 'r' || o, case when left(split_part(l, E'\t', 5), 1) = 'a' then 'app' else 'list' end,
         base + split_part(l, E'\t', 3)::int, pe.name, pe.email, pe.phone, pr.rigi_name, split_part(l, E'\t', 4)::numeric,
         case substr(split_part(l, E'\t', 5), 2, 1) when 'A' then 'Ads' when 'O' then 'Organic' end
    from regexp_split_to_table(p_rows, E'\n') with ordinality t(l, o)
    join private.rigi_people pe on pe.tenant_id = p_tenant and pe.i = split_part(l, E'\t', 1)::int
    join private.rigi_products pr on pr.tenant_id = p_tenant and pr.i = split_part(l, E'\t', 2)::int
  on conflict (tenant_id, rid) do nothing;

  return jsonb_build_object(
    'products', (select count(*) from private.rigi_products where tenant_id = p_tenant),
    'people', (select count(*) from private.rigi_people where tenant_id = p_tenant),
    'rows', (select count(*) from private.rigi_rows where tenant_id = p_tenant),
    'amount', (select sum(amt) from private.rigi_rows where tenant_id = p_tenant));
end $$;
revoke all on function public.rigi_stage(uuid, jsonb, text, text) from public, anon, authenticated;
grant execute on function public.rigi_stage(uuid, jsonb, text, text) to service_role;

-- staged rows → courses (source rigi), leads (matched by phone, then email, else new), purchases (pay_source rigi) + payments
create or replace function private.rigi_apply(p_tenant uuid)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare biz uuid; n_new_leads int; n_pur int;
begin
  select id into biz from public.businesses where tenant_id = p_tenant and is_active order by sort_order limit 1;

  -- courses: the same course already in the CRM gets the Rigi tag; the rest are made (source rigi, tag Rigi)
  update private.rigi_products rp set product_id = x.id
    from private.rigi_course_map m join public.products x on x.name = m.product_name
   where rp.tenant_id = p_tenant and x.tenant_id = p_tenant and m.rigi_name = rp.rigi_name and rp.product_id is null;
  insert into public.products (tenant_id, business_id, name, kind, source, external_ref, price, is_active, tags)
  select p_tenant, biz, rp.name, 'product', 'rigi', 'rigi:' || rp.rigi_name,
         coalesce((select mode() within group (order by r.amt) from private.rigi_rows r
                    where r.tenant_id = p_tenant and r.product = rp.rigi_name and r.kind = 'app'), 0), true, array['Rigi']
    from private.rigi_products rp
   where rp.tenant_id = p_tenant and rp.product_id is null
     and not exists (select 1 from public.products x where x.tenant_id = p_tenant and x.external_ref = 'rigi:' || rp.rigi_name);
  update private.rigi_products rp set product_id = x.id from public.products x
   where rp.tenant_id = p_tenant and rp.product_id is null and x.tenant_id = p_tenant and x.external_ref = 'rigi:' || rp.rigi_name;
  update public.products x set tags = array_append(x.tags, 'Rigi')
    from private.rigi_products rp
   where rp.tenant_id = p_tenant and rp.product_id = x.id and not ('Rigi' = any (x.tags));

  -- people → existing leads: phone (last 9 digits), then email
  with lp as (
    select distinct on (d) d, id from (
      select right(regexp_replace(coalesce(phone, ''), '\D', '', 'g'), 9) d, id, created_at from public.leads where tenant_id = p_tenant
      union all
      select right(regexp_replace(coalesce(whatsapp, ''), '\D', '', 'g'), 9), id, created_at from public.leads where tenant_id = p_tenant) z
    where length(d) = 9 order by d, created_at)
  update private.rigi_people pe set lead_id = lp.id from lp
   where pe.tenant_id = p_tenant and pe.lead_id is null and lp.d = right(regexp_replace(coalesce(pe.phone, ''), '\D', '', 'g'), 9);
  with le as (
    select distinct on (lower(email)) lower(email) e, id from public.leads where tenant_id = p_tenant and email like '%@%' order by lower(email), created_at)
  update private.rigi_people pe set lead_id = le.id from le
   where pe.tenant_id = p_tenant and pe.lead_id is null and le.e = lower(trim(pe.email));

  -- new leads (dated by their first Rigi purchase)
  with ins as (
    insert into public.leads (tenant_id, business_id, first_name, last_name, email, phone, created_at)
    select p_tenant, biz, split_part(coalesce(pe.name, 'Rigi student'), ' ', 1),
           nullif(trim(substr(coalesce(pe.name, ''), length(split_part(coalesce(pe.name, ''), ' ', 1)) + 1)), ''),
           pe.email, coalesce(nullif(regexp_replace(coalesce(pe.phone, ''), '[^0-9+]', '', 'g'), ''), '-'),
           (select min(r.day) from private.rigi_rows r where r.tenant_id = p_tenant and r.name is not distinct from pe.name
              and r.phone is not distinct from pe.phone and r.email is not distinct from pe.email)::timestamp at time zone 'Asia/Kolkata'
      from private.rigi_people pe where pe.tenant_id = p_tenant and pe.lead_id is null
    returning id, email, phone)
  select count(*) into n_new_leads from ins;
  with lp as (
    select distinct on (d) d, id from (select right(regexp_replace(coalesce(phone, ''), '\D', '', 'g'), 9) d, id, created_at from public.leads where tenant_id = p_tenant) z
     where length(d) = 9 order by d, created_at)
  update private.rigi_people pe set lead_id = lp.id from lp
   where pe.tenant_id = p_tenant and pe.lead_id is null and lp.d = right(regexp_replace(coalesce(pe.phone, ''), '\D', '', 'g'), 9);
  with le as (select distinct on (lower(email)) lower(email) e, id from public.leads where tenant_id = p_tenant and email like '%@%' order by lower(email), created_at)
  update private.rigi_people pe set lead_id = le.id from le
   where pe.tenant_id = p_tenant and pe.lead_id is null and le.e = lower(trim(pe.email));

  -- rows → lead + course
  update private.rigi_rows r set lead_id = pe.lead_id
    from private.rigi_people pe
   where r.tenant_id = p_tenant and pe.tenant_id = p_tenant and r.lead_id is null
     and r.name is not distinct from pe.name and r.phone is not distinct from pe.phone and r.email is not distinct from pe.email;
  update private.rigi_rows r set product_id = rp.product_id
    from private.rigi_products rp where r.tenant_id = p_tenant and rp.tenant_id = p_tenant and rp.rigi_name = r.product and r.product_id is null;

  -- purchases + payments
  with src as (
    select r.*, p.name pname from private.rigi_rows r join public.products p on p.id = r.product_id
     where r.tenant_id = p_tenant and r.purchase_id is null and r.lead_id is not null),
  ins as (
    insert into public.purchases (tenant_id, business_id, lead_id, product_id, name, price, gst_amount, total_amount, purchase_date, status, notes, pay_source, external_ref, purchased_at)
    select p_tenant, biz, s.lead_id, s.product_id, left(s.pname, 200), s.amt, 0, s.amt, s.day, 'active',
           case when s.kind = 'app' then 'Paid on Rigi (old platform)' else 'On Rigi course list (no payment found)' end
             || coalesce(' · ' || s.note, ''),
           'rigi', 'rigi:' || s.rid, s.day::timestamp at time zone 'Asia/Kolkata'
      from src s
    returning id, external_ref)
  update private.rigi_rows r set purchase_id = ins.id, match_note = 'done'
    from ins where r.tenant_id = p_tenant and 'rigi:' || r.rid = ins.external_ref;
  get diagnostics n_pur = row_count;

  insert into public.purchase_payments (tenant_id, purchase_id, label, amount, paid_on, status, note)
  select p_tenant, r.purchase_id, 'Rigi', r.amt, r.day, 'paid', 'Rigi (old platform)'
    from private.rigi_rows r
   where r.tenant_id = p_tenant and r.purchase_id is not null and r.amt > 0
     and not exists (select 1 from public.purchase_payments pp where pp.purchase_id = r.purchase_id);

  return jsonb_build_object('courses', (select count(*) from private.rigi_products where tenant_id = p_tenant and product_id is not null),
    'new_leads', n_new_leads, 'purchases', n_pur,
    'amount', (select sum(total_amount) from public.purchases where tenant_id = p_tenant and pay_source = 'rigi'),
    'no_lead', (select count(*) from private.rigi_rows where tenant_id = p_tenant and lead_id is null));
end $$;
revoke all on function private.rigi_apply(uuid) from public, anon, authenticated;

-- Billing → Purchases: the old platform's (Rigi) purchases are their own kind
create or replace function private.purchase_kind(p_ref text, p_created_by uuid, p_pushed timestamp with time zone)
returns text language sql immutable set search_path to '' as $$
  select case when p_ref like 'rigi:%' then 'rigi'
              when p_ref like 'tagmango-manual:%' or p_created_by is not null or p_pushed is not null or p_ref is null then 'manual'
              else 'paid' end
$$;

-- Sampann Sadhana reports: "21 Days of Manifestation Mastery Batch 2" (number at the end) is Batch 2 too
create or replace function private.mgmt_batch_no(p_prog text, p_name text)
returns integer language sql immutable set search_path to '' as $$
  select case when p_prog = 'mog' then substring(p_name from '\(Season\s+(\d+)\)')::int
              else coalesce(substring(p_name from '^\s*Batch\s+(\d+)')::int,
                            substring(p_name from '21 Days of Manifestation Mastery\s+Batch\s+(\d+)\s*$')::int) end
$$;

-- the background report refresh does every report in one go: with the old-platform (Rigi) history it needs more than 2 minutes
select cron.alter_job(jobid, command := $c$set statement_timeout = '10min'; select private.mgmt_report_refresh_due()$c$)
  from cron.job where jobname = 'reports-refresh';
