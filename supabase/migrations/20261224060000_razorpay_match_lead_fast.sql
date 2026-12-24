-- Razorpay payment → its lead: by the phone index (leads_tenant_phone10) and an email index, so a batch of 100 saves in time
create index if not exists leads_tenant_email_lower on public.leads (tenant_id, lower(email)) where email is not null;

CREATE OR REPLACE FUNCTION private.razorpay_match_lead()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare ph text := right(regexp_replace(coalesce(new.phone, ''), '\D', '', 'g'), 10);
begin
  if new.lead_id is not null then return new; end if;
  if length(ph) = 10 then
    select l.id into new.lead_id from public.leads l
     where l.tenant_id = new.tenant_id and not coalesce(l.is_archived, false)
       and right(regexp_replace(l.phone, '\D', '', 'g'), 10) = ph
     order by l.created_at desc limit 1;
  end if;
  if new.lead_id is null and nullif(trim(new.email), '') is not null then
    select l.id into new.lead_id from public.leads l
     where l.tenant_id = new.tenant_id and not coalesce(l.is_archived, false) and l.email is not null and lower(l.email) = lower(trim(new.email))
     order by l.created_at desc limit 1;
  end if;
  return new;
end $function$;
