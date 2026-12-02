-- Payments list: each payment's time (the TagMango order's time; a payment added by hand: when it was added, if that
-- was the same day) and sorted by date and time
select private.patch_fn(
  'public.tm_payment_rows(uuid,text,date,date,text,integer,integer,text,text[])',
  'public.tm_payment_rows(uuid,text,date,date,text,integer,integer,text,text[])',
  array[
    '    select pp.id, pp.purchase_id, pp.label, pp.amount, pp.paid_on, pp.due_on, pp.status, pp.note,',
    '    select pp.id, pp.purchase_id, pp.label, pp.amount, pp.paid_on, pp.due_on, pp.status, pp.note,
           coalesce(case when pp.label = ''TagMango'' then pu.purchased_at end,
                    case when (pp.created_at at time zone ''Asia/Kolkata'')::date = coalesce(pp.paid_on, pp.due_on) then pp.created_at end) as paid_at,',
    'case when p_sort = ''date_asc'' then coalesce(paid_on, due_on) end asc nulls last,',
    'case when p_sort = ''date_asc'' then coalesce(paid_on, due_on) end asc nulls last, case when p_sort = ''date_asc'' then paid_at end asc nulls last,',
    'coalesce(paid_on, due_on) desc nulls last, id',
    'coalesce(paid_on, due_on) desc nulls last, paid_at desc nulls last, id'
  ]);
grant execute on function public.tm_payment_rows(uuid,text,date,date,text,integer,integer,text,text[]) to anon, authenticated, service_role;
