-- Razorpay: every 5 minutes one call per account, side by side (each account gets a whole run for its new payments and
-- its older history); a just-connected account is started at once (System Connections → Connect: the test action)
create or replace function public.razorpay_kick_account(p_id uuid)
returns void language sql security definer set search_path to ''
as $$
  select net.http_post(
    url := 'https://tnnjudehqalkgglzkfik.supabase.co/functions/v1/razorpay',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', public.workflow_cron_secret()),
    body := jsonb_build_object('action', 'cron', 'id', p_id),
    timeout_milliseconds := 55000
  );
$$;
revoke execute on function public.razorpay_kick_account(uuid) from public, anon, authenticated;
grant execute on function public.razorpay_kick_account(uuid) to service_role;

CREATE OR REPLACE FUNCTION private.kick_razorpay()
 RETURNS void
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select public.razorpay_kick_account(i.id)
    from public.integrations i
   where i.provider = 'razorpay' and i.is_enabled;
$function$;
