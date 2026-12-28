-- Daily reports for the Daily Ads Report workflow (Pride): the numbers of 3 WhatsApp reports, for one day (India time)
-- and the 15 days ending on it. Read only.
--   daily   (template daily_lead_report):    new leads by funnel (FB / Google), follow-ups (talked = not Not answered /
--            Switched off / Busy / Wrong number), Callyzer calls, meetings, the day's leads by category
--   days15  (template lead_report_15_days):  leads, all those leads by category, meetings (booked → done), closings by
--            funnel and FB / Google, calls & follow-ups
--   action  (template ads_action_plan):      FB ad sets / Google campaigns that spent ₹10,000+ in 15 days with no closing
--            → stop; ones with closings → working; FB vs Google
-- Closing = the lead is in Closed, or a payment came on its invoice / booking (either one counts).
-- A lead's source: Google = gclid / source Google / utm google; FB = fbclid / source Facebook, Instagram, Audience Network /
-- utm fb, ig, an, wa, meta; else Other.
create or replace function private.lead_src(l public.leads, src_name text) returns text
language sql immutable as $$
  select case
    when l.gclid is not null or src_name ilike 'google%' or l.utm_source ilike 'google%' then 'Google'
    when l.fbclid is not null or src_name ilike any (array['facebook%', 'instagram%']) or lower(coalesce(l.utm_source, '')) in ('fb', 'ig', 'an', 'wa', 'meta', 'facebook', 'instagram') then 'FB'
    else 'Other' end
$$;

create or replace function public.crm_daily_reports(p_tenant uuid, p_day date) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  d0 timestamptz := (p_day::timestamp at time zone 'Asia/Kolkata');
  d1 timestamptz := ((p_day + 1)::timestamp at time zone 'Asia/Kolkata');
  f0 date := p_day - 14;
  f0t timestamptz := ((p_day - 14)::timestamp at time zone 'Asia/Kolkata');
  lbl text := to_char(p_day, 'FMDD Mon');
  r jsonb := '{}'::jsonb;
  v text; v2 text; v3 text; v4 text; v5 text; v6 text;
  n_fu int; n_talk int; n_int int; n_calls int; n_conn int; talk int;
  temp_lbl constant jsonb := '{"new":"New","hot":"Hot","warm":"Warm","cold":"Cold","not_interested":"Not interested","closed":"Closed","c_not_qualified":"Not qualified"}';
begin
  -- leads of the 15 days, with funnel, source and closing
  create temp table if not exists _rl (id uuid, funnel text, src text, temp text, created timestamptz, adset text, campaign text, closed boolean, paid numeric) on commit drop;
  truncate _rl;
  insert into _rl
  select l.id, coalesce(f.name, 'No funnel'), private.lead_src(l, s.name), coalesce(l.temperature, 'new'), l.created_at, l.ad_adset, l.ad_campaign,
         l.temperature = 'closed'
           or exists (select 1 from public.invoices i where i.lead_id = l.id and i.paid_amount > 0)
           or exists (select 1 from public.bookings b where b.lead_id = l.id and b.paid_amount > 0),
         coalesce((select sum(i.paid_amount) from public.invoices i where i.lead_id = l.id), 0)
    from public.leads l left join public.funnels f on f.id = l.funnel_id left join public.lead_sources s on s.id = l.source_id
   where l.tenant_id = p_tenant and not l.is_archived and l.created_at >= f0t and l.created_at < d1 and l.funnel_id is not null;

  -- ===== daily =====
  select coalesce(sum(n), 0) || coalesce(' (' || string_agg(funnel || ' ' || n || ': ' || parts, ' · ' order by n desc) || ')', '') into v2
    from (select funnel, sum(c) n, string_agg(src || ' ' || c, ', ' order by c desc) parts
            from (select funnel, src, count(*) c from _rl where created >= d0 group by 1, 2) x group by funnel) y;
  select count(*), count(*) filter (where o.name is not null and o.name not in ('Not answered', 'Switched off', 'Busy', 'Wrong number')),
         count(*) filter (where o.name ilike '%interested%' and o.name not ilike '%not interested%')
    into n_fu, n_talk, n_int
    from public.follow_ups f left join public.follow_up_outcomes o on o.id = f.outcome_id
   where f.tenant_id = p_tenant and f.completed_at >= d0 and f.completed_at < d1;
  v3 := n_fu || ' done · talked to ' || n_talk || ' (not counting Not answered / Switched off / Busy / Wrong number) · interested ' || n_int;
  select count(*), count(*) filter (where duration_sec > 0), coalesce(sum(duration_sec), 0) into n_calls, n_conn, talk
    from public.callyzer_team_calls where tenant_id = p_tenant and started_at >= d0 and started_at < d1;
  v4 := n_calls || ' calls · ' || n_conn || ' connected · ' || (talk / 3600) || 'h ' || lpad(((talk % 3600) / 60)::text, 2, '0') || 'm talk';
  select 'Booked ' || count(*) filter (where m.created_at >= d0 and m.created_at < d1)
         || ' · held ' || count(*) filter (where m.meeting_date = p_day and m.status = 'done')
         || ' · no-show ' || count(*) filter (where m.meeting_date = p_day and m.status = 'no_show')
    into v5 from public.meetings m where m.tenant_id = p_tenant and m.lead_id is not null and (m.created_at >= d0 or m.meeting_date >= p_day);
  select coalesce(string_agg(coalesce(temp_lbl ->> temp, temp) || ' ' || n, ' · ' order by n desc), 'No new leads') into v6
    from (select temp, count(*) n from _rl where created >= d0 group by 1) x;
  r := r || jsonb_build_object('daily', jsonb_build_object('1', lbl, '2', v2, '3', v3, '4', v4, '5', v5, '6', v6));

  -- ===== 15 days =====
  select coalesce(sum(n), 0) || coalesce(' (' || string_agg(funnel || ' ' || n || ': ' || parts, ' · ' order by n desc) || ')', '') into v2
    from (select funnel, sum(c) n, string_agg(src || ' ' || c, ', ' order by c desc) parts
            from (select funnel, src, count(*) c from _rl group by 1, 2) x group by funnel) y;
  select coalesce(string_agg(coalesce(temp_lbl ->> temp, temp) || ' ' || n, ' · ' order by n desc), '-') into v3
    from (select temp, count(*) n from _rl group by 1) x;
  select coalesce(string_agg(funnel || ': ' || leads || ' leads → ' || booked || ' meetings booked → ' || done || ' done' || case when noshow > 0 then ' (' || noshow || ' no-show)' else '' end, ' · ' order by leads desc), 'No meetings') into v4
    from (select x.funnel, count(distinct x.id) leads, count(m.id) booked, count(m.id) filter (where m.status = 'done') done, count(m.id) filter (where m.status = 'no_show') noshow
            from _rl x left join public.meetings m on m.lead_id = x.id and m.tenant_id = p_tenant group by 1) y;
  select coalesce(sum(n), 0) || coalesce(' (' || string_agg(funnel || ' ' || n || ': ' || parts, ' · ' order by n desc) || ')', '') || case when sum(paid) > 0 then ' · received ₹' || to_char(sum(paid), 'FM99,99,99,990') else '' end into v5
    from (select funnel, sum(c) n, string_agg(src || ' ' || c, ', ' order by c desc) parts, sum(p) paid
            from (select funnel, src, count(*) c, sum(paid) p from _rl where closed group by 1, 2) x group by funnel) y;
  if v5 is null or v5 like '0%' then v5 := '0 closings from these leads'; end if;
  select count(*), count(*) filter (where o.name is not null and o.name not in ('Not answered', 'Switched off', 'Busy', 'Wrong number')) into n_fu, n_talk
    from public.follow_ups f left join public.follow_up_outcomes o on o.id = f.outcome_id
   where f.tenant_id = p_tenant and f.completed_at >= f0t and f.completed_at < d1;
  select count(*), count(*) filter (where duration_sec > 0) into n_calls, n_conn
    from public.callyzer_team_calls where tenant_id = p_tenant and started_at >= f0t and started_at < d1;
  v6 := n_fu || ' follow-ups (talked to ' || n_talk || ') · ' || n_calls || ' calls, ' || n_conn || ' connected';
  r := r || jsonb_build_object('days15', jsonb_build_object('1', to_char(f0, 'FMDD Mon') || ' – ' || lbl, '2', v2, '3', v3, '4', v4, '5', v5, '6', v6));

  -- ===== action plan: FB ad sets and Google campaigns, 15 days =====
  create temp table if not exists _ru (kind text, name text, spend numeric, leads int, closings int) on commit drop;
  truncate _ru;
  insert into _ru
  select 'FB', a.name, sum(i.spend), 0, 0
    from public.meta_insights i join public.meta_adsets a on a.adset_id = i.adset_id and a.tenant_id = i.tenant_id
   where i.tenant_id = p_tenant and i.day between f0 and p_day group by a.name;
  insert into _ru
  select 'Google', c.name, sum(i.spend), 0, 0
    from public.google_insights i join public.google_campaigns c on c.campaign_id = i.campaign_id and c.tenant_id = i.tenant_id and c.account_id = i.account_id
   where i.tenant_id = p_tenant and i.level = 'campaign' and i.day between f0 and p_day group by c.name;
  update _ru u set leads = (select count(*) from _rl x where (u.kind = 'FB' and x.adset = u.name) or (u.kind = 'Google' and x.campaign = u.name and x.src = 'Google')),
                   closings = (select count(*) from _rl x where x.closed and ((u.kind = 'FB' and x.adset = u.name) or (u.kind = 'Google' and x.campaign = u.name and x.src = 'Google'))) where true;
  select string_agg(kind || ' “' || name || '”: ₹' || to_char(spend, 'FM99,99,990') || ', ' || leads || ' leads, 0 closings', ' · ' order by spend desc) into v2
    from _ru where spend >= 10000 and closings = 0;
  v2 := coalesce('Stop these: ' || v2 || ' — high spend, no closing.', 'Nothing to stop: no ad set / campaign spent ₹10,000+ in 15 days without a closing.');
  select string_agg(kind || ' “' || name || '”: ₹' || to_char(spend, 'FM99,99,990') || ', ' || leads || ' leads, ' || closings || ' closing' || case when closings > 1 then 's' else '' end || ' (₹' || to_char(spend / closings, 'FM99,99,990') || ' per closing)', ' · ' order by closings desc, spend) into v3
    from _ru where closings > 0;
  v3 := coalesce(v3 || ' — keep these running.', 'No ad set / campaign has a closing in these 15 days yet.')
        || coalesce(' Top spend: ' || (select string_agg(kind || ' “' || name || '” ₹' || to_char(spend, 'FM99,99,990') || ' (' || leads || ' leads)', ' · ' order by spend desc)
                                         from (select * from _ru where spend >= 1 order by spend desc limit 3) t) || '.', '');
  select string_agg(s.src || ': ₹' || to_char(coalesce(sp.spend, 0), 'FM99,99,990') || ', ' || s.leads || ' leads'
                    || case when s.leads > 0 and coalesce(sp.spend, 0) > 0 then ' (CPL ₹' || to_char(sp.spend / s.leads, 'FM99,990') || ')' else '' end
                    || ', ' || s.positive || ' hot/warm, ' || s.meetings || ' meetings, ' || s.closings || ' closing' || case when s.closings = 1 then '' else 's' end, ' · ' order by s.src)
    into v4
    from (select x.src, count(*) leads, count(*) filter (where x.temp in ('hot', 'warm')) positive, count(*) filter (where x.closed) closings,
                 count(*) filter (where exists (select 1 from public.meetings m where m.lead_id = x.id)) meetings
            from _rl x where x.src in ('FB', 'Google') group by 1) s
    left join (select kind, sum(spend) spend from _ru group by 1) sp on sp.kind = s.src;
  r := r || jsonb_build_object('action', jsonb_build_object('1', to_char(f0, 'FMDD Mon') || ' – ' || lbl, '2', v2, '3', v3, '4', coalesce(v4, '-')));
  return r;
end $$;
revoke all on function public.crm_daily_reports(uuid, date) from public, anon, authenticated;
grant execute on function public.crm_daily_reports(uuid, date) to service_role;
