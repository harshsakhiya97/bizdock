-- Subscriptions: the payment parts planned when it's added (due date + amount).
-- Paid parts are also saved as payments. Next due follows the parts: the first part the payments so far don't cover.
create table if not exists public.subscription_parts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  subscription_id uuid not null references public.subscriptions(id) on delete cascade,
  due_on date not null,
  amount numeric not null check (amount > 0),
  created_at timestamptz not null default now()
);
create index if not exists subscription_parts_sub on public.subscription_parts (subscription_id, due_on);
alter table public.subscription_parts enable row level security;
drop policy if exists "subscription_parts: members" on public.subscription_parts;
create policy "subscription_parts: members" on public.subscription_parts for all to authenticated using (private.is_member(tenant_id)) with check (private.is_member(tenant_id));
grant select, insert, update on public.subscription_parts to authenticated;

create or replace function private.subscription_next_due(p_sub uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_paid numeric; v_on date; v_amt numeric;
begin
  if not exists (select 1 from public.subscription_parts where subscription_id = p_sub) then return; end if;
  select coalesce(sum(amount), 0) into v_paid from public.subscription_payments where subscription_id = p_sub;
  select x.due_on, least(x.amount, x.cum - v_paid) into v_on, v_amt
    from (select due_on, amount, sum(amount) over (order by due_on, created_at, id) cum
            from public.subscription_parts where subscription_id = p_sub) x
   where x.cum > v_paid
   order by x.cum limit 1;
  update public.subscriptions set next_due_on = v_on, next_due_amount = v_amt
   where id = p_sub and (next_due_on is distinct from v_on or next_due_amount is distinct from v_amt);
end $$;

create or replace function private.subscription_next_due_trg() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform private.subscription_next_due(coalesce(new.subscription_id, old.subscription_id));
  return null;
end $$;

drop trigger if exists subscription_parts_next_due on public.subscription_parts;
create trigger subscription_parts_next_due after insert or update or delete on public.subscription_parts
  for each row execute function private.subscription_next_due_trg();
drop trigger if exists subscription_payments_next_due on public.subscription_payments;
create trigger subscription_payments_next_due after insert or update or delete on public.subscription_payments
  for each row execute function private.subscription_next_due_trg();

-- each part also has a name ("Advance", "Part 2") and a comment, like a purchase's parts
alter table public.subscription_parts add column if not exists label text, add column if not exists note text;
