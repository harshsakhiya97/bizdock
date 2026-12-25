-- Webinar → Participants → Pride Student: lead tags give everyone tagged (was capped at 20,000)
create or replace function public.erp_tag_people(p_tenant uuid, p_tags text[])
returns jsonb language sql stable security definer set search_path to '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('name', x.name, 'email', x.email, 'phone', x.phone)), '[]'::jsonb)
    from (
      select trim(concat_ws(' ', l.first_name, l.last_name)) name, coalesce(trim(l.email), '') email, coalesce(nullif(l.phone, ''), l.whatsapp, '') phone
        from public.leads l
       where l.tenant_id = p_tenant and not l.is_archived and l.tags && p_tags and public.erp_can(p_tenant)
       order by l.created_at, l.id
       limit 100000
    ) x
$$;
