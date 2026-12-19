-- The pride-erp edge function reads the ERP MySQL password from Supabase Vault (secret 'pride_erp_db_pass',
-- added once by hand: select vault.create_secret('<password>', 'pride_erp_db_pass')). Only the service role may call this.
create or replace function public.erp_db_pass()
returns text
language sql stable security definer set search_path to ''
as $$ select decrypted_secret from vault.decrypted_secrets where name = 'pride_erp_db_pass' limit 1 $$;
revoke all on function public.erp_db_pass() from public, anon, authenticated;
grant execute on function public.erp_db_pass() to service_role;
