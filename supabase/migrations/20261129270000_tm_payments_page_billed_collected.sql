-- Invoices: Billed (invoice totals) apart from Collected (payment parts marked Paid); paying students = paid something
do $m$
declare d text;
begin
  select pg_get_functiondef(p.oid) into d from pg_proc p join pg_namespace s on s.oid=p.pronamespace where s.nspname='public' and p.proname='tm_payments_page';
  if position('''collected''' in d) = 0 then
    d := replace(d, $a$'buyers', count(distinct lead_id)) from f)$a$,
      $a$'buyers', count(distinct lead_id) filter (where coalesce(paid_amount, 0) > 0),
                'billed', coalesce(sum(total_amount), 0),
                'collected', coalesce(sum(paid_amount), 0),
                'due', coalesce(sum(greatest(total_amount - coalesce(paid_amount, 0), 0)) filter (where status <> 'cancelled'), 0),
                'unpaid', count(*) filter (where status <> 'cancelled' and coalesce(paid_amount, 0) < total_amount - 0.01)) from f)$a$);
    if position('''collected''' in d) = 0 then raise exception 'stats clause not found'; end if;
    execute d;
  end if;
end $m$;
