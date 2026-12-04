-- Subscription follow-up (paid in parts): next due date and amount (what the student promised), last payment, renewal date.
-- Rectify Data: why each manual access looks off.
alter table public.subscriptions add column if not exists next_due_on date;
alter table public.subscriptions add column if not exists next_due_amount numeric;

drop function if exists public.subscriptions_list(uuid);
create or replace function public.subscriptions_list(p_tenant uuid)
returns table (id uuid, lead_id uuid, student text, phone text, plan_id uuid, plan text, months int, start_date date, end_date date, start_batch int,
               amount numeric, paid numeric, pending numeric, source text, note text, cancelled_at timestamptz, status text, days_left int, courses jsonb,
               created_at timestamptz, last_paid_on date, last_paid_amount numeric, payments int, next_due_on date, next_due_amount numeric, renewal_on date)
language sql stable security definer set search_path = '' as $$
  select s.id, s.lead_id, concat_ws(' ', l.first_name, l.last_name), l.phone, s.plan_id, pl.name, pl.months, s.start_date, s.end_date, s.start_batch,
         s.amount, pd.paid, greatest(s.amount - pd.paid, 0), s.source, s.note, s.cancelled_at,
         case when s.cancelled_at is not null then 'cancelled'
              when s.end_date < (now() at time zone 'Asia/Kolkata')::date then 'expired'
              when s.end_date <= (now() at time zone 'Asia/Kolkata')::date + 15 then 'expiring'
              when s.start_date > (now() at time zone 'Asia/Kolkata')::date then 'upcoming'
              else 'active' end,
         (s.end_date - (now() at time zone 'Asia/Kolkata')::date)::int,
         coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'tm', pu.tm_status, 'error', pu.tm_error) order by p.name)
                     from public.subscription_grants g join public.products p on p.id = g.product_id left join public.purchases pu on pu.id = g.purchase_id
                    where g.subscription_id = s.id), '[]'::jsonb),
         s.created_at, lp.paid_on, lp.amount, pd.n, s.next_due_on, s.next_due_amount, s.end_date + 1
    from public.subscriptions s join public.subscription_plans pl on pl.id = s.plan_id join public.leads l on l.id = s.lead_id
    cross join lateral (
      select case when s.source = 'tagmango' then s.amount else coalesce(sum(sp.amount), 0) end paid, count(sp.*)::int n
        from public.subscription_payments sp where sp.subscription_id = s.id) pd
    left join lateral (select sp.paid_on, sp.amount from public.subscription_payments sp where sp.subscription_id = s.id
                        order by sp.paid_on desc nulls last, sp.created_at desc limit 1) lp on true
   where s.tenant_id = p_tenant and private.is_member(p_tenant)
   order by s.end_date desc
$$;
revoke all on function public.subscriptions_list(uuid) from public, anon;
grant execute on function public.subscriptions_list(uuid) to authenticated;

-- Rectify Data: the reasons a manual access looks off
drop function if exists public.access_review_list(uuid);
create or replace function public.access_review_list(p_tenant uuid)
returns table (id uuid, lead_id uuid, student text, phone text, email text, product_id uuid, course text, given_on date, note text,
               access_kind text, subscription_id uuid, plan text, suggest_id uuid, suggest text, subs jsonb, issues text[])
language sql stable security definer set search_path = '' as $$
  select pu.id, pu.lead_id, concat_ws(' ', l.first_name, l.last_name), l.phone, l.email, pu.product_id, p.name, pu.purchase_date, pu.notes,
         pu.access_kind, pu.subscription_id, lp.name,
         sg.id, sg.label,
         coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'label', pl.name || ' · ' || to_char(s.start_date, 'DD Mon YYYY') || ' – ' || to_char(s.end_date, 'DD Mon YYYY')) order by s.start_date desc)
                     from public.subscriptions s join public.subscription_plans pl on pl.id = s.plan_id where s.lead_id = pu.lead_id), '[]'::jsonb),
         array_remove(array[
           case when paid.n = 0 then 'Never paid for any course: ₹0 access only' end,
           case when same.n > 0 then 'Also bought this course (paid): double entry' end,
           case when not exists (select 1 from public.subscriptions s where s.lead_id = pu.lead_id) then 'Has no subscription' end,
           case when exists (select 1 from public.subscriptions s where s.lead_id = pu.lead_id)
                 and not exists (select 1 from public.subscriptions s where s.lead_id = pu.lead_id and pu.purchase_date between s.start_date - 30 and s.end_date)
                then 'Given outside the subscription dates' end,
           case when pu.notes ilike '%access active%' and exists (select 1 from public.subscriptions s where s.lead_id = pu.lead_id)
                 and not exists (select 1 from public.subscriptions s where s.lead_id = pu.lead_id and s.cancelled_at is null and s.end_date >= (now() at time zone 'Asia/Kolkata')::date)
                then 'Access still on, subscription ended' end,
           case when pu.subscription_id is not null and ls.end_date < (now() at time zone 'Asia/Kolkata')::date and pu.notes ilike '%access active%'
                then 'Linked subscription ended, access still on' end
         ], null)
    from public.purchases pu join public.leads l on l.id = pu.lead_id join public.products p on p.id = pu.product_id
    left join public.subscriptions ls on ls.id = pu.subscription_id left join public.subscription_plans lp on lp.id = ls.plan_id
    cross join lateral (select count(*) n from public.purchases x where x.lead_id = pu.lead_id and x.status = 'active' and x.total_amount > 0) paid
    cross join lateral (select count(*) n from public.purchases x where x.lead_id = pu.lead_id and x.product_id = pu.product_id and x.status = 'active' and x.total_amount > 0) same
    left join lateral (
      select s.id, pl.name || ' · ' || to_char(s.start_date, 'DD Mon YYYY') || ' – ' || to_char(s.end_date, 'DD Mon YYYY') label
        from public.subscriptions s join public.subscription_plans pl on pl.id = s.plan_id
       where s.lead_id = pu.lead_id and s.cancelled_at is null
       order by (pu.purchase_date between s.start_date - 30 and s.end_date) desc, (pu.product_id = any (pl.fixed_courses)) desc, s.start_date desc
       limit 1) sg on true
   where pu.tenant_id = p_tenant and pu.status = 'active' and pu.notes like 'Given on TagMango%' and private.is_staff(p_tenant)
   order by pu.purchase_date desc
$$;
revoke all on function public.access_review_list(uuid) from public, anon;
grant execute on function public.access_review_list(uuid) to authenticated;
