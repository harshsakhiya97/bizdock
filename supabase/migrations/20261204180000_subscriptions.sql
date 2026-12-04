-- Subscriptions (Amiett): a student gets several courses / batches for 6 or 12 months.
--  plan: a batch series (e.g. Sampann Sadhana: one "Batch N" a month → N … N+months-1) and / or fixed courses (Inner Circle, webinars…)
--  subscription: a student on a plan from a start date (and start batch); added in the CRM or made from a TagMango "Edition" purchase
--  grants: each included course the student gets, as a ₹0 purchase that the TagMango sync orders on TagMango

create table if not exists public.subscription_plans (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  name text not null,
  months int not null check (months between 1 and 36),
  series_group text,                       -- a major course whose "Batch N" courses come one a month
  fixed_courses uuid[] not null default '{}',
  tm_products uuid[] not null default '{}', -- TagMango courses whose purchase starts this plan (the "Editions")
  price numeric not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, name)
);

create table if not exists public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  lead_id uuid not null references public.leads(id) on delete cascade,
  plan_id uuid not null references public.subscription_plans(id),
  start_date date not null,
  end_date date not null,
  start_batch int,
  amount numeric not null default 0,
  source text not null default 'crm' check (source in ('crm', 'tagmango')),
  purchase_id uuid references public.purchases(id) on delete set null,
  note text,
  cancelled_at timestamptz,
  cancel_reason text,
  reminded jsonb not null default '{}'::jsonb,
  created_by uuid references public.tenant_members(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (purchase_id)
);
create index if not exists subscriptions_lead on public.subscriptions (lead_id);
create index if not exists subscriptions_end on public.subscriptions (tenant_id, end_date);

create table if not exists public.subscription_grants (
  subscription_id uuid not null references public.subscriptions(id) on delete cascade,
  product_id uuid not null references public.products(id) on delete cascade,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  purchase_id uuid references public.purchases(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (subscription_id, product_id)
);

alter table public.subscription_plans enable row level security;
alter table public.subscriptions enable row level security;
alter table public.subscription_grants enable row level security;
drop policy if exists "subscription_plans: members" on public.subscription_plans;
create policy "subscription_plans: members" on public.subscription_plans for all to authenticated using (private.is_member(tenant_id)) with check (private.is_member(tenant_id));
drop policy if exists "subscriptions: members" on public.subscriptions;
create policy "subscriptions: members" on public.subscriptions for all to authenticated using (private.is_member(tenant_id)) with check (private.is_member(tenant_id));
drop policy if exists "subscription_grants: read" on public.subscription_grants;
create policy "subscription_grants: read" on public.subscription_grants for select to authenticated using (private.is_member(tenant_id));
grant select, insert, update on public.subscription_plans, public.subscriptions to authenticated;
grant select on public.subscription_grants to authenticated;

-- "Batch 29: Sampann Sadhana" → 29
create or replace function private.batch_no(p_name text) returns int language sql immutable as $$
  select (regexp_match(coalesce(p_name, ''), '^\s*Batch\s+(\d+)\s*:', 'i'))[1]::int
$$;

-- the courses a subscription includes that exist now
create or replace function private.subscription_courses(p_sub uuid) returns setof uuid
language sql stable security definer set search_path = '' as $$
  select p.id from public.subscriptions s join public.subscription_plans pl on pl.id = s.plan_id
    join public.products p on p.tenant_id = s.tenant_id
   where s.id = p_sub
     and (p.id = any (pl.fixed_courses)
          or (pl.series_group is not null and s.start_batch is not null and p.course_group = pl.series_group
              and private.batch_no(p.name) between s.start_batch and s.start_batch + pl.months - 1))
$$;

-- give a subscription's courses (those not had yet) as ₹0 purchases; the TagMango sync orders them on TagMango
create or replace function private.subscription_grant(p_sub uuid) returns int
language plpgsql security definer set search_path = '' as $$
declare s record; c record; v_pur uuid; n int := 0;
begin
  select su.*, pl.name plan_name into s from public.subscriptions su join public.subscription_plans pl on pl.id = su.plan_id where su.id = p_sub;
  if s.id is null or s.cancelled_at is not null or s.end_date < (now() at time zone 'Asia/Kolkata')::date then return 0; end if;
  -- a TagMango Edition already gives its batches on TagMango: only record it
  if s.source = 'tagmango' then return 0; end if;
  for c in select p.id, p.name, p.business_id from public.products p where p.id in (select private.subscription_courses(p_sub))
                and not exists (select 1 from public.subscription_grants g where g.subscription_id = p_sub and g.product_id = p.id) loop
    select id into v_pur from public.purchases where lead_id = s.lead_id and product_id = c.id and status = 'active' limit 1;
    if v_pur is null then
      insert into public.purchases (tenant_id, business_id, lead_id, product_id, name, price, gst_amount, total_amount, purchase_date, status, notes)
      values (s.tenant_id, c.business_id, s.lead_id, c.id, left(c.name, 200), 0, 0, 0, greatest(s.start_date, (now() at time zone 'Asia/Kolkata')::date), 'active',
              'Included in subscription: ' || s.plan_name)
      returning id into v_pur;
      n := n + 1;
    end if;
    insert into public.subscription_grants (subscription_id, product_id, tenant_id, purchase_id) values (p_sub, c.id, s.tenant_id, v_pur)
    on conflict do nothing;
  end loop;
  return n;
end $$;

-- a new subscription: give its courses at once
create or replace function private.subscription_after_insert() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform private.subscription_grant(new.id);
  return null;
end $$;
drop trigger if exists subscriptions_grant on public.subscriptions;
create trigger subscriptions_grant after insert on public.subscriptions for each row execute function private.subscription_after_insert();

-- a new batch (from TagMango): give it to everyone whose subscription covers it
create or replace function private.subscription_new_course() returns trigger language plpgsql security definer set search_path = '' as $$
declare s record;
begin
  for s in select su.id from public.subscriptions su join public.subscription_plans pl on pl.id = su.plan_id
            where su.tenant_id = new.tenant_id and su.cancelled_at is null and su.end_date >= (now() at time zone 'Asia/Kolkata')::date
              and (new.id = any (pl.fixed_courses) or (pl.series_group is not null and new.course_group = pl.series_group)) loop
    perform private.subscription_grant(s.id);
  end loop;
  return null;
end $$;
drop trigger if exists products_subscription_grant on public.products;
create trigger products_subscription_grant after insert or update of course_group on public.products for each row
  when (new.course_group is not null) execute function private.subscription_new_course();

-- a TagMango "Edition" purchase (a plan's TagMango course) starts a subscription: "(Batches 29 to 34)" gives the start batch
create or replace function private.subscription_from_purchase() returns trigger language plpgsql security definer set search_path = '' as $$
declare pl record; v_name text;
begin
  if new.status <> 'active' or new.product_id is null or new.lead_id is null then return null; end if;
  select * into pl from public.subscription_plans where tenant_id = new.tenant_id and is_active and new.product_id = any (tm_products) limit 1;
  if pl.id is null then return null; end if;
  select name into v_name from public.products where id = new.product_id;
  insert into public.subscriptions (tenant_id, lead_id, plan_id, start_date, end_date, start_batch, amount, source, purchase_id, note)
  values (new.tenant_id, new.lead_id, pl.id, new.purchase_date, (new.purchase_date + make_interval(months => pl.months))::date - 1,
          (regexp_match(coalesce(v_name, ''), 'Batches\s+(\d+)', 'i'))[1]::int, new.total_amount, 'tagmango', new.id, 'From ' || coalesce(v_name, 'a TagMango purchase'))
  on conflict (purchase_id) do nothing;
  return null;
end $$;
drop trigger if exists purchases_subscription on public.purchases;
create trigger purchases_subscription after insert on public.purchases for each row execute function private.subscription_from_purchase();

-- the list: every subscription with its student, plan, status and courses given
create or replace function public.subscriptions_list(p_tenant uuid)
returns table (id uuid, lead_id uuid, student text, phone text, plan_id uuid, plan text, months int, start_date date, end_date date, start_batch int,
               amount numeric, source text, note text, cancelled_at timestamptz, status text, days_left int, courses jsonb, created_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select s.id, s.lead_id, concat_ws(' ', l.first_name, l.last_name), l.phone, s.plan_id, pl.name, pl.months, s.start_date, s.end_date, s.start_batch,
         s.amount, s.source, s.note, s.cancelled_at,
         case when s.cancelled_at is not null then 'cancelled'
              when s.end_date < (now() at time zone 'Asia/Kolkata')::date then 'expired'
              when s.end_date <= (now() at time zone 'Asia/Kolkata')::date + 15 then 'expiring'
              when s.start_date > (now() at time zone 'Asia/Kolkata')::date then 'upcoming'
              else 'active' end,
         (s.end_date - (now() at time zone 'Asia/Kolkata')::date)::int,
         coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'tm', pu.tm_status, 'error', pu.tm_error) order by p.name)
                     from public.subscription_grants g join public.products p on p.id = g.product_id left join public.purchases pu on pu.id = g.purchase_id
                    where g.subscription_id = s.id), '[]'::jsonb),
         s.created_at
    from public.subscriptions s join public.subscription_plans pl on pl.id = s.plan_id join public.leads l on l.id = s.lead_id
   where s.tenant_id = p_tenant and private.is_member(p_tenant)
   order by s.end_date desc
$$;
revoke all on function public.subscriptions_list(uuid) from public, anon;
grant execute on function public.subscriptions_list(uuid) to authenticated;

-- expiry reminders: WhatsApp (Interakt template "subscription_expiry_reminder") 7 days and 1 day before the end, once each
create or replace function private.subscription_reminders() returns int
language plpgsql security definer set search_path = '' as $$
declare r record; cfg jsonb; ph text; vals text[]; n int := 0; tag text;
begin
  for r in
    select s.id, s.tenant_id, s.end_date, s.reminded, pl.name plan, l.first_name, l.phone,
           (s.end_date - (now() at time zone 'Asia/Kolkata')::date) left_days
      from public.subscriptions s join public.subscription_plans pl on pl.id = s.plan_id join public.leads l on l.id = s.lead_id
      join public.tenants t on t.id = s.tenant_id and 'subscription-reminders' = any (coalesce(t.extra_pages, '{}'))
     where s.cancelled_at is null and (s.end_date - (now() at time zone 'Asia/Kolkata')::date) in (7, 1)
  loop
    tag := 'd' || r.left_days;
    if r.reminded ? tag then continue; end if;
    select config into cfg from public.integrations where tenant_id = r.tenant_id and provider = 'whatsapp' and is_enabled and config->>'vendor' = 'interakt';
    ph := right(regexp_replace(coalesce(r.phone, ''), '\D', '', 'g'), 10);
    if cfg is not null and length(ph) = 10 then
      vals := array[coalesce(nullif(trim(r.first_name), ''), 'there'), r.plan, to_char(r.end_date, 'FMDD Mon YYYY'), r.left_days::text || case when r.left_days = 1 then ' day' else ' days' end];
      perform net.http_post(
        url := 'https://api.interakt.ai/v1/public/message/',
        body := jsonb_build_object('countryCode', '+91', 'phoneNumber', ph, 'type', 'Template', 'callbackData', 'subscription-reminder',
          'template', jsonb_build_object('name', 'subscription_expiry_reminder', 'languageCode', 'en', 'bodyValues', to_jsonb(vals))),
        headers := jsonb_build_object('Authorization', 'Basic ' || regexp_replace(trim(cfg->>'api_key'), '^Basic\s+', ''), 'Content-Type', 'application/json'),
        timeout_milliseconds := 30000);
      insert into public.whatsapp_logs (tenant_id, direction, phone, template, params, body, source, status)
      values (r.tenant_id, 'out', ph, 'subscription_expiry_reminder', to_jsonb(vals),
              format(E'Hi %s,\n\nYour %s subscription ends on %s (%s left).', vals[1], vals[2], vals[3], vals[4]), 'app', 'sent');
      n := n + 1;
    end if;
    update public.subscriptions set reminded = reminded || jsonb_build_object(tag, now()) where id = r.id;
  end loop;
  return n;
end $$;
revoke all on function private.subscription_reminders() from public, anon, authenticated;

-- Amiett: the two Sampann Sadhana plans (their TagMango Editions start them), and the reminders on
insert into public.subscription_plans (tenant_id, name, months, series_group, tm_products, price)
select 'a9bcb05d-64c1-4037-8812-e659303ae35e', x.name, x.months, 'Sampann Sadhana',
       coalesce((select array_agg(id) from public.products where tenant_id = 'a9bcb05d-64c1-4037-8812-e659303ae35e' and name ~* x.pat), '{}'), x.price
  from (values ('Sampann Sadhana · 6 months', 6, 'sampann sadhana: 6 month edition', 5000), ('Sampann Sadhana · 1 year', 12, 'sampann sadhana: 1 year edition', 10000)) x(name, months, pat, price)
on conflict (tenant_id, name) do nothing;
update public.tenants set extra_pages = extra_pages || array['/subscriptions', 'subscription-reminders']
 where id = 'a9bcb05d-64c1-4037-8812-e659303ae35e' and not ('/subscriptions' = any (coalesce(extra_pages, '{}')));

-- the Editions bought before this: their subscriptions (records only)
insert into public.subscriptions (tenant_id, lead_id, plan_id, start_date, end_date, start_batch, amount, source, purchase_id, note)
select pu.tenant_id, pu.lead_id, pl.id, pu.purchase_date, (pu.purchase_date + make_interval(months => pl.months))::date - 1,
       (regexp_match(p.name, 'Batches\s+(\d+)', 'i'))[1]::int, pu.total_amount, 'tagmango', pu.id, 'From ' || p.name
  from public.purchases pu join public.products p on p.id = pu.product_id
  join public.subscription_plans pl on pl.tenant_id = pu.tenant_id and pu.product_id = any (pl.tm_products)
 where pu.tenant_id = 'a9bcb05d-64c1-4037-8812-e659303ae35e' and pu.status = 'active' and pu.lead_id is not null
on conflict (purchase_id) do nothing;

select cron.schedule('subscription-reminders', '31 4 * * *', $$select private.subscription_reminders()$$);
