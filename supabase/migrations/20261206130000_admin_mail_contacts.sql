-- BizDock admin → Email: To / Cc / Bcc suggestions — everyone already in the mail (senders and recipients), most used
-- first, matched on the name or the address. Platform owners only. New function only.
create or replace function public.admin_mail_contacts(p_q text default '')
returns table (name text, address text, uses int, last_at timestamptz)
language sql stable security definer set search_path = '' as $$
  with people as (
    select m.from_name as name, m.from_email as address, m.sent_at
    from public.admin_mail_messages m
    where m.from_email is not null
    union all
    select x->>'name', x->>'address', m.sent_at
    from public.admin_mail_messages m, jsonb_array_elements(m.to_list || m.cc_list || m.bcc_list) x
  ), q as (select lower(trim(coalesce(p_q, ''))) as q)
  select
    (array_agg(nullif(trim(p.name), '') order by p.sent_at desc) filter (where nullif(trim(p.name), '') is not null))[1] as name,
    lower(p.address) as address,
    count(*)::int as uses,
    max(p.sent_at) as last_at
  from people p, q
  where private.is_platform_owner()
    and coalesce(p.address, '') like '%@%'
    and lower(p.address) not in (select a.email from public.admin_mail_accounts a)
    and (q.q = '' or strpos(lower(p.address), q.q) > 0 or strpos(lower(coalesce(p.name, '')), q.q) > 0)
  group by lower(p.address), q.q
  order by bool_or(starts_with(lower(p.address), q.q) or starts_with(lower(coalesce(p.name, '')), q.q)) desc, count(*) desc, max(p.sent_at) desc
  limit 8;
$$;
revoke all on function public.admin_mail_contacts(text) from public, anon;
grant execute on function public.admin_mail_contacts(text) to authenticated;
