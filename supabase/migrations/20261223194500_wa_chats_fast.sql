-- WhatsApp logs → Chats timed out ("canceling statement due to statement timeout") on big workspaces (Amiett ~56k
-- messages / 23k numbers in 90 days). Same answer, built cheaper:
--  * each conversation keeps only its last message's id while grouping; the full message is read for the shown page only
--  * the lead's name is joined for the shown page only (and for every conversation only while searching)
--  * a member who doesn't see everything: the numbers they may see are worked out once (their leads, and the leads of
--    the members whose WhatsApp they see) and matched with a hash, not checked message by message
create or replace function public.wa_chats(p_tenant uuid, p_from date, p_to date, p_q text default null::text, p_offset integer default 0, p_limit integer default 20, p_live boolean default false, p_account uuid default null::uuid)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to ''
as $function$
declare
  v_all boolean := private.is_platform_owner() or private.has_permission(p_tenant, 'settings', 'edit')
                   or private.area_scope(p_tenant, 'whatsapp') = 'all';
  v_scope text;
  v_wa text;
  v_biz uuid[];
  v_subs uuid[];
  v_team uuid[];
  v_me uuid;
  v_wa_by uuid[] := '{}';
  v_phs text[] := '{}';
  v_q text := lower(trim(coalesce(p_q, '')));
  v_digits text := regexp_replace(coalesce(p_q, ''), '\D', '', 'g');
  v_cut timestamptz := now() - interval '24 hours';
  v_out jsonb;
begin
  if not v_all then
    if not private.is_member(p_tenant) then return jsonb_build_object('rows', '[]'::jsonb, 'all', 0, 'live', 0, 'waiting', 0); end if;
    v_me := private.my_member_id(p_tenant);
    select coalesce(array_agg(x), '{}') into v_team from private.my_team(p_tenant) x;
    -- the leads they see (lead scope)
    v_scope := coalesce(private.lead_scope(p_tenant), 'none');
    if v_scope <> 'none' then
      select coalesce(array_agg(b.id), '{}') into v_biz from public.businesses b
       where b.tenant_id = p_tenant and private.can_access_business(b.id);
      select coalesce(array_agg(s.id), '{}') into v_subs from public.sub_businesses s
       where s.business_id = any (v_biz) and private.can_access_sub(s.business_id, s.id);
      select coalesce(array_agg(distinct private.ph10(l.phone)), '{}') into v_phs
        from public.leads l
       where l.tenant_id = p_tenant and coalesce(l.phone, '') <> ''
         and l.business_id = any (v_biz)
         and (l.sub_business_id is null or l.sub_business_id = any (v_subs))
         and case v_scope when 'all' then true
               when 'team' then l.owner_id is null or l.owner_id = any (v_team)
               when 'own' then l.owner_id = v_me else false end;
    end if;
    -- WhatsApp scope (as private.can_see_wa): messages sent by them / their team, and their / their team's leads' numbers
    v_wa := private.area_scope(p_tenant, 'whatsapp');
    if v_wa in ('team', 'own') then
      v_wa_by := case v_wa when 'team' then v_team else array_remove(array[v_me], null) end;
      select v_phs || coalesce(array_agg(distinct private.ph10(l.phone)), '{}') into v_phs
        from public.leads l
       where l.tenant_id = p_tenant and coalesce(l.phone, '') <> '' and l.owner_id = any (v_wa_by);
    end if;
  end if;

  with vis as (
    select distinct ph from unnest(v_phs) ph
  ), w as (
    select w.id, w.direction, w.phone, w.lead_id, w.sent_at, w.account_id
      from public.whatsapp_logs w
     where w.tenant_id = p_tenant
       and (p_account is null or w.account_id = p_account)
       and (p_from is null or w.sent_at >= (p_from::timestamp at time zone 'Asia/Kolkata'))
       and (p_to is null or w.sent_at < ((p_to + 1)::timestamp at time zone 'Asia/Kolkata'))
       and (v_all or w.sent_by = any (v_wa_by) or private.ph10(w.phone) in (select ph from vis))
  ), c as (
    select w.phone, w.account_id,
           (array_agg(w.id order by w.sent_at desc))[1] as last_id,
           (array_agg(w.direction order by w.sent_at desc))[1] as last_dir,
           max(w.sent_at) as last_at,
           max(w.sent_at) filter (where w.direction = 'in') as last_in,
           count(*) filter (where w.direction = 'in') as replies,
           (array_agg(w.lead_id order by w.sent_at desc) filter (where w.lead_id is not null))[1] as lead_id
      from w group by w.phone, w.account_id
  ), f as (
    select c.* from c
     where v_q = ''
        or (length(v_digits) >= 1 and c.phone like '%' || v_digits || '%')
        or exists (select 1 from public.leads l where l.id = c.lead_id
                     and lower(trim(concat_ws(' ', l.first_name, l.last_name))) like '%' || v_q || '%')
  ), pg as (
    select * from f where not p_live or f.last_in > v_cut
     order by f.last_at desc offset greatest(p_offset, 0) limit least(greatest(p_limit, 1), 200)
  )
  select jsonb_build_object(
    'all', (select count(*) from f),
    'live', (select count(*) from f where f.last_in > v_cut),
    'waiting', (select count(*) from f where f.last_in > v_cut and f.last_dir = 'in'),
    'rows', coalesce((
      select jsonb_agg(jsonb_build_object('phone', x.phone, 'account_id', x.account_id,
                                          'name', coalesce(trim(concat_ws(' ', l.first_name, l.last_name)), ''),
                                          'last', m.j, 'replies', x.replies, 'last_in', x.last_in) order by x.last_at desc)
        from pg x
        left join public.leads l on l.id = x.lead_id
        cross join lateral (
          select row_to_json(r)::jsonb as j from (
            select w.id, w.direction, w.phone, w.lead_id, w.template, w.body, w.source, w.workflow_id, w.status, w.error,
                   w.sent_at, w.delivered_at, w.read_at, w.account_id
              from public.whatsapp_logs w where w.id = x.last_id) r
        ) m), '[]'::jsonb))
    into v_out;
  return v_out;
end $function$;
