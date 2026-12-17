-- Failed payments (course_checkouts) in rupees: a dollar / euro try at that day's rate
create or replace function private.tm_to_inr(p_amount numeric, p_currency text, p_at timestamptz)
returns numeric language sql stable security definer set search_path = '' as $$
  select case when p_amount is null then null
              when coalesce(upper(nullif(trim(p_currency), '')), 'INR') = 'INR' then p_amount
              else round(p_amount * (select k.inr from private.fx_rate_on(upper(p_currency), (p_at at time zone 'Asia/Kolkata')::date) k), 2) end
$$;

select private.tm_patch('public.course_group_people(uuid,text,text,text,integer,integer,date,date,uuid)'::regprocedure,
  '(array_agg(c.currency order by c.attempted_at desc))[1] currency',
  '(array_agg(c.currency order by c.attempted_at desc))[1] currency,
             (array_agg(private.tm_to_inr(c.amount, c.currency, c.attempted_at) order by c.attempted_at desc))[1] amount_inr');
select private.tm_patch('public.course_set_people(uuid,uuid[],text,text,integer,integer,date,date)'::regprocedure,
  '(array_agg(c.amount order by c.attempted_at desc))[1] amount',
  '(array_agg(c.amount order by c.attempted_at desc))[1] amount,
             (array_agg(c.currency order by c.attempted_at desc))[1] currency,
             (array_agg(private.tm_to_inr(c.amount, c.currency, c.attempted_at) order by c.attempted_at desc))[1] amount_inr');

-- course_checkouts.amount_inr (computed field: select 'amount_inr' through the API)
create or replace function public.amount_inr(c public.course_checkouts)
returns numeric language sql stable security definer set search_path = '' as $$
  select private.tm_to_inr(c.amount, c.currency, c.attempted_at)
$$;
grant execute on function public.amount_inr(public.course_checkouts) to authenticated;

-- students lists: when they last bought (date and time)
select private.tm_patch('public.course_group_people(uuid,text,text,text,integer,integer,date,date,uuid)'::regprocedure,
  'max(pu.purchase_date) last_date,',
  'max(pu.purchase_date) last_date, max(coalesce(pu.purchased_at, pu.created_at)) last_bought_at,');
select private.tm_patch('public.course_set_people(uuid,uuid[],text,text,integer,integer,date,date)'::regprocedure,
  'max(pu.purchase_date) last_date,',
  'max(pu.purchase_date) last_date, max(coalesce(pu.purchased_at, pu.created_at)) last_bought_at,');
