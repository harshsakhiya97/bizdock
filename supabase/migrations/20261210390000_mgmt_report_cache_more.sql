-- Keep the new report numbers ready too (report cache): more functions; one-argument or two-argument by their own signature.
create or replace function private.mgmt_report_fns()
returns text[] language sql immutable set search_path = '' as $$
  select array['mgmt_batches', 'mgmt_maa', 'mgmt_ic', 'mgmt_renewals', 'mgmt_growth', 'mgmt_product', 'mgmt_group',
               'mgmt_x_batches', 'mgmt_x_maa', 'mgmt_x_ic', 'mgmt_x_renewals', 'mgmt_x_growth', 'mgmt_x_product', 'mgmt_x_group', 'mgmt_leads']
$$;

create or replace function private.mgmt_report_run(p_tenant uuid, p_fn text, p_arg text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare res jsonb; v_args int;
begin
  if not (p_fn = any (private.mgmt_report_fns())) then raise exception 'Unknown report %', p_fn; end if;
  select max(p.pronargs) into v_args from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = p_fn;
  if v_args = 1 then
    execute format('select public.%I($1)', p_fn) into res using p_tenant;
  else
    execute format('select public.%I($1, $2)', p_fn) into res using p_tenant, p_arg;
  end if;
  return res;
end $$;
revoke all on function private.mgmt_report_run(uuid, text, text) from public, anon, authenticated;
