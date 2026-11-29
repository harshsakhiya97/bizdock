-- TagMango course prices to the paisa (1694.07 + 18% GST = ₹1,999, as TagMango charges), not rounded to the rupee.
-- (Existing courses were updated once from TagMango's course list.)
do $m$
declare d text;
begin
  select pg_get_functiondef(p.oid) into d from pg_proc p join pg_namespace s on s.oid=p.pronamespace where s.nspname='public' and p.proname='tagmango_import';
  if position($a$(r->>'price')::numeric, 0)))$a$ in d) > 0 then
    d := replace(d, $a$round(coalesce((r->>'inrAmount')::numeric, (r->>'price')::numeric, 0)))$a$, $a$round(coalesce((r->>'inrAmount')::numeric, (r->>'price')::numeric, 0), 2))$a$);
    d := replace(d, $a$price = round(coalesce((r->>'inrAmount')::numeric, (r->>'price')::numeric, price)),$a$, $a$price = round(coalesce((r->>'inrAmount')::numeric, (r->>'price')::numeric, price), 2),$a$);
    if position($a$(r->>'price')::numeric, price), 2)$a$ in d) = 0 then raise exception 'price clause not found'; end if;
    execute d;
  end if;
end $m$;
