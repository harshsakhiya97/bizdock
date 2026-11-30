-- Column sorting on the server for the page-by-page lists (Invoices, Payments, Purchases): p_sort = <column>_<asc|desc>
do $m$
declare d text;
begin
  select pg_get_functiondef('public.tm_payments_page(uuid, text, date, date, uuid, text, integer, integer)'::regprocedure) into d;
  d := replace(d, $a$p_limit integer DEFAULT 25)$a$, $a$p_limit integer DEFAULT 25, p_sort text DEFAULT NULL::text)$a$);
  d := replace(d, $a$jsonb_agg(to_jsonb(x) order by x.purchase_date desc, x.id)$a$, $a$jsonb_agg(to_jsonb(x) - 'rn' order by x.rn)$a$);
  d := replace(d, $a$select * from f order by purchase_date desc, id offset$a$, $a$select f.*, row_number() over (order by case when p_sort = 'date_asc' then purchase_date end asc nulls last, case when p_sort = 'student_asc' then lower(buyer) end asc, case when p_sort = 'student_desc' then lower(buyer) end desc, case when p_sort = 'course_asc' then lower(name) end asc, case when p_sort = 'course_desc' then lower(name) end desc, case when p_sort = 'amount_asc' then total_amount end asc nulls last, case when p_sort = 'amount_desc' then total_amount end desc nulls last, case when p_sort = 'paid_asc' then paid_amount end asc nulls last, case when p_sort = 'paid_desc' then paid_amount end desc nulls last, purchase_date desc nulls last, id) rn from f order by case when p_sort = 'date_asc' then purchase_date end asc nulls last, case when p_sort = 'student_asc' then lower(buyer) end asc, case when p_sort = 'student_desc' then lower(buyer) end desc, case when p_sort = 'course_asc' then lower(name) end asc, case when p_sort = 'course_desc' then lower(name) end desc, case when p_sort = 'amount_asc' then total_amount end asc nulls last, case when p_sort = 'amount_desc' then total_amount end desc nulls last, case when p_sort = 'paid_asc' then paid_amount end asc nulls last, case when p_sort = 'paid_desc' then paid_amount end desc nulls last, purchase_date desc nulls last, id offset$a$);
  if position('p_sort' in d) = 0 or position('row_number()' in d) = 0 then raise exception 'tm_payments_page: pattern not found'; end if;
  execute 'drop function public.tm_payments_page(uuid, text, date, date, uuid, text, integer, integer)';
  execute d;
end $m$;
do $m$
declare d text;
begin
  select pg_get_functiondef('public.tm_payment_rows(uuid, text, date, date, text, integer, integer)'::regprocedure) into d;
  d := replace(d, $a$p_limit integer DEFAULT 25)$a$, $a$p_limit integer DEFAULT 25, p_sort text DEFAULT NULL::text)$a$);
  d := replace(d, $a$jsonb_agg(to_jsonb(x) order by x.d desc nulls last, x.id)$a$, $a$jsonb_agg(to_jsonb(x) - 'rn' order by x.rn)$a$);
  d := replace(d, $a$select f.*, coalesce(f.paid_on, f.due_on) d from f
                 order by coalesce(f.paid_on, f.due_on) desc nulls last, f.id
                offset$a$, $a$select f.*, row_number() over (order by case when p_sort = 'date_asc' then coalesce(paid_on, due_on) end asc nulls last, case when p_sort = 'student_asc' then lower(buyer) end asc, case when p_sort = 'student_desc' then lower(buyer) end desc, case when p_sort = 'course_asc' then lower(course) end asc, case when p_sort = 'course_desc' then lower(course) end desc, case when p_sort = 'amount_asc' then amount end asc nulls last, case when p_sort = 'amount_desc' then amount end desc nulls last, case when p_sort = 'paid_asc' then amount end asc nulls last, case when p_sort = 'paid_desc' then amount end desc nulls last, coalesce(paid_on, due_on) desc nulls last, id) rn from f order by case when p_sort = 'date_asc' then coalesce(paid_on, due_on) end asc nulls last, case when p_sort = 'student_asc' then lower(buyer) end asc, case when p_sort = 'student_desc' then lower(buyer) end desc, case when p_sort = 'course_asc' then lower(course) end asc, case when p_sort = 'course_desc' then lower(course) end desc, case when p_sort = 'amount_asc' then amount end asc nulls last, case when p_sort = 'amount_desc' then amount end desc nulls last, case when p_sort = 'paid_asc' then amount end asc nulls last, case when p_sort = 'paid_desc' then amount end desc nulls last, coalesce(paid_on, due_on) desc nulls last, id offset$a$);
  if position('p_sort' in d) = 0 or position('row_number()' in d) = 0 then raise exception 'tm_payment_rows: pattern not found'; end if;
  execute 'drop function public.tm_payment_rows(uuid, text, date, date, text, integer, integer)';
  execute d;
end $m$;
do $m$
declare d text;
begin
  select pg_get_functiondef('public.purchases_page(uuid, text, text, uuid, date, date, integer, integer)'::regprocedure) into d;
  d := replace(d, $a$p_limit integer DEFAULT 20)$a$, $a$p_limit integer DEFAULT 20, p_sort text DEFAULT NULL::text)$a$);
  d := replace(d, $a$jsonb_agg(to_jsonb(x) order by x.purchase_date desc, x.purchased_at desc nulls last, x.id)$a$, $a$jsonb_agg(to_jsonb(x) - 'rn' order by x.rn)$a$);
  d := replace(d, $a$select * from f order by purchase_date desc, purchased_at desc nulls last, id
                offset$a$, $a$select f.*, row_number() over (order by case when p_sort = 'date_asc' then purchase_date end asc nulls last, case when p_sort = 'student_asc' then lower(buyer) end asc, case when p_sort = 'student_desc' then lower(buyer) end desc, case when p_sort = 'course_asc' then lower(name) end asc, case when p_sort = 'course_desc' then lower(name) end desc, case when p_sort = 'amount_asc' then total_amount end asc nulls last, case when p_sort = 'amount_desc' then total_amount end desc nulls last, case when p_sort = 'paid_asc' then paid_amount end asc nulls last, case when p_sort = 'paid_desc' then paid_amount end desc nulls last, purchase_date desc nulls last, purchased_at desc nulls last, id) rn from f order by case when p_sort = 'date_asc' then purchase_date end asc nulls last, case when p_sort = 'student_asc' then lower(buyer) end asc, case when p_sort = 'student_desc' then lower(buyer) end desc, case when p_sort = 'course_asc' then lower(name) end asc, case when p_sort = 'course_desc' then lower(name) end desc, case when p_sort = 'amount_asc' then total_amount end asc nulls last, case when p_sort = 'amount_desc' then total_amount end desc nulls last, case when p_sort = 'paid_asc' then paid_amount end asc nulls last, case when p_sort = 'paid_desc' then paid_amount end desc nulls last, purchase_date desc nulls last, purchased_at desc nulls last, id offset$a$);
  if position('p_sort' in d) = 0 or position('row_number()' in d) = 0 then raise exception 'purchases_page: pattern not found'; end if;
  execute 'drop function public.purchases_page(uuid, text, text, uuid, date, date, integer, integer)';
  execute d;
end $m$;
grant execute on function public.tm_payments_page(uuid, text, date, date, uuid, text, integer, integer, text) to authenticated;
grant execute on function public.tm_payment_rows(uuid, text, date, date, text, integer, integer, text) to authenticated;
grant execute on function public.purchases_page(uuid, text, text, uuid, date, date, integer, integer, text) to authenticated;
