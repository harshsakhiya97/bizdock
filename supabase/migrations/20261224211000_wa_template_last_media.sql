-- WhatsApp templates page: the image / video / PDF each template last went out with on one account
-- (from WhatsApp logs; shown on the template's card when no link is set in Change video). Read only.
create or replace function public.wa_template_last_media(p_account uuid)
returns table (template text, media_url text, sent_at timestamptz)
language sql stable security invoker set search_path = public as $$
  select distinct on (l.template) l.template, l.params->>'header_url', l.sent_at
  from public.whatsapp_logs l
  where l.account_id = p_account and l.direction = 'out' and l.template is not null
    and l.params->>'header_url' like 'https://%'
  order by l.template, l.sent_at desc
$$;
grant execute on function public.wa_template_last_media(uuid) to authenticated;
