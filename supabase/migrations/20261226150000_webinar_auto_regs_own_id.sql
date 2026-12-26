-- webinar_auto_regs.id was pg_net's request id; pg_net's request ids started again from 1 (its queue is unlogged),
-- so new requests hit ids already used: "duplicate key webinar_auto_regs_pkey" every minute in webinar-csv-people.
-- Rows now get their own id; the pg_net request id is kept in request_id (old rows: id is the request id).
-- Only adds a column, a sequence and a default; no data is changed or deleted.
alter table private.webinar_auto_regs add column if not exists request_id bigint;
create sequence if not exists private.webinar_auto_regs_id_seq;
select setval('private.webinar_auto_regs_id_seq', greatest((select coalesce(max(id), 0) from private.webinar_auto_regs), 1) + 1000);
alter table private.webinar_auto_regs alter column id set default nextval('private.webinar_auto_regs_id_seq');
alter sequence private.webinar_auto_regs_id_seq owned by private.webinar_auto_regs.id;

do $$
declare f text; d text; n text;
begin
  foreach f in array array['private.webinar_csv_tick', 'private.webinar_audience_tick'] loop
    d := pg_get_functiondef(f::regproc);
    n := replace(d, 'insert into private.webinar_auto_regs (id, tenant_id,', 'insert into private.webinar_auto_regs (request_id, tenant_id,');
    if n = d then raise exception 'insert not found in %', f; end if;
    if f = 'private.webinar_audience_tick' then
      d := n;
      n := replace(d, 'from net._http_response where id = q.id;', 'from net._http_response where id = coalesce(q.request_id, q.id);');
      if n = d then raise exception 'response lookup not found in %', f; end if;
    end if;
    execute n;
  end loop;
end $$;
