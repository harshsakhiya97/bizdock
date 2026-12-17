-- One-off (Parikshit Sir, 15 Dec 2026): the webinar sheets (Coach 2025, Coach 2026, OSP 2026) into Parenting Coaching as leads.
-- 1. private.pk_stage_raw: the three sheets as read from Google Sheets (TSV)
-- 2. private.pk_stage_leads: one row per person (last 10 digits of the phone), cleaned, numbered
-- 3. private.pk_import_staged(from, to): imports rows from..to, set-based, quiet (no AI insight). A person already in the business
--    (same last 10 digits) is not added again: only empty email / city are filled, tags and extra fields are added to.
-- Run 15-16 Dec 2026: 111,187 people; 104,237 new leads, the rest already there (updated). New tables and functions only.

create table if not exists private.pk_stage_raw (k text primary key, content text not null, fetched_at timestamptz not null default now());
create table if not exists private.pk_stage_leads (n int primary key, ph text not null unique, row jsonb not null);
revoke all on private.pk_stage_raw, private.pk_stage_leads from public, anon, authenticated;

create or replace function private.pk_clean(v text)
returns text language sql immutable set search_path to '' as $$
  select case when lower(trim(coalesce(v, ''))) in ('', '--', '-', 'none', 'nan', 'select child''s age group') then '' else trim(v) end
$$;

create or replace function private.pk_src(v text)
returns text language sql immutable set search_path to '' as $$
  select case lower(private.pk_clean(v))
    when '' then ''
    when 'fb' then 'Facebook' when 'facebook' then 'Facebook' when 'face book' then 'Facebook'
    when 'googleads' then 'Google' when 'google ads' then 'Google' when 'google' then 'Google'
    when 'ig' then 'Instagram' when 'instagram' then 'Instagram' when 'insta' then 'Instagram'
    when 'wp' then 'WhatsApp' when 'whatsapp' then 'WhatsApp'
    when 'yt' then 'YouTube' when 'youtube' then 'YouTube' when 'you tube' then 'YouTube'
    when 'website' then 'Website' when 'sms' then 'SMS' when 'email' then 'Email' when 'voice call' then 'Telecalling'
    when 'mobile app' then 'App' when 'app' then 'App'
    else 'Other' end
$$;

-- "dd-mm-yy hh:mi" as written in the sheet; a few were saved month first (mm-dd-yy): read those that way.
-- Also "07-17-2026 11:02 AM" (month first, as Google shows a saved date); a day of 12 or less there was typed day first.
create or replace function private.pk_sheet_time(v text)
returns timestamp language plpgsql immutable set search_path to '' as $$
declare s text := private.pk_clean(v); t timestamp;
begin
  if s ~ '^\d{2}-\d{2}-\d{4} \d{1,2}:\d{2} ?[AP]M' then
    t := to_timestamp(s, 'MM-DD-YYYY HH12:MI AM')::timestamp;
    if extract(day from t) <= 12 then t := make_timestamp(extract(year from t)::int, extract(day from t)::int, extract(month from t)::int, extract(hour from t)::int, extract(minute from t)::int, 0); end if;
    return t;
  end if;
  if s !~ '^\d{2}-\d{2}-\d{2} \d{1,2}:\d{2}' then return null; end if;
  if substr(s, 4, 2)::int > 12 then return to_timestamp(s, 'MM-DD-YY HH24:MI')::timestamp; end if;
  return to_timestamp(s, 'DD-MM-YY HH24:MI')::timestamp;
exception when others then return null;
end $$;

create or replace function private.pk_age(v text)
returns text language sql immutable set search_path to '' as $$
  select case replace(private.pk_clean(v), ' ', '')
    when 'Oct-15' then '10-15' when '05-Oct' then '5-10' when '5-Oct' then '5-10'
    else replace(private.pk_clean(v), ' ', '') end
$$;

-- build private.pk_stage_leads from private.pk_stage_raw
create or replace function private.pk_stage_build()
returns int language plpgsql security definer set search_path to '' as $$
declare v_n int;
begin
  truncate private.pk_stage_leads;
  with lines as (
    select r.k sk, l.ord, string_to_array(l.line, E'\t') c,
           case r.k when 'coach2025' then 1 when 'coach2026' then 2 else 3 end so
    from private.pk_stage_raw r
    cross join lateral regexp_split_to_table(r.content, E'\r?\n') with ordinality l(line, ord)
    where l.ord > 1 and l.line <> ''
  ),
  coach as (
    select so * 10000000 + ord seq, right(regexp_replace(coalesce(c[4], ''), '\D', '', 'g'), 10) ph,
           trim(concat_ws(' ', private.pk_clean(c[1]), private.pk_clean(c[2]))) nm, lower(private.pk_clean(c[3])) em, private.pk_clean(c[5]) city,
           private.pk_src(c[8]) src, case when sk = 'coach2025' then 'Coach Webinar 2025' else 'Coach Webinar 2026' end tag,
           case when sk = 'coach2025' then '2025' else '2026' end yr,
           replace(private.pk_clean(c[9]), 'Webinar ', '') st, private.pk_clean(c[6]) exp, private.pk_clean(c[7]) chal
    from lines where sk in ('coach2025', 'coach2026')
  ),
  osp as (
    select so * 10000000 + ord seq, right(regexp_replace(coalesce(c[4], ''), '\D', '', 'g'), 10) ph,
           trim(concat_ws(' ', private.pk_clean(c[1]), private.pk_clean(c[2]))) nm, lower(private.pk_clean(c[3])) em, private.pk_clean(c[7]) city,
           private.pk_src(c[10]) src, replace(private.pk_clean(c[11]), 'Webinar ', '') st,
           private.pk_sheet_time(c[5]) j, private.pk_sheet_time(c[6]) lv, private.pk_age(c[8]) age, private.pk_clean(c[9]) reason
    from lines where sk = 'osp2026'
  ),
  allp as (
    select ph, seq, nm, em, city, src, tag from coach where length(ph) = 10
    union all select ph, seq, nm, em, city, src, 'OSP Webinar 2026' from osp where length(ph) = 10
  ),
  base as (
    select ph,
           (array_agg(nm order by seq desc) filter (where nm <> ''))[1] nm,
           (array_agg(em order by seq desc) filter (where em <> ''))[1] em,
           (array_agg(city order by seq desc) filter (where city <> ''))[1] city,
           (array_agg(src order by seq desc) filter (where src <> ''))[1] src,
           string_agg(distinct tag, ', ' order by tag) tags
    from allp group by ph
  ),
  rk as (select 'Attended' s, 3 r union all select 'Partially Attended', 2 union all select 'Not Attended', 1),
  cagg as (
    select c.ph,
           string_agg(distinct c.yr, ', ' order by c.yr) yrs,
           (array_agg(c.st order by coalesce(rk.r, 0) desc, c.seq desc) filter (where c.st <> ''))[1] st,
           (array_agg(c.exp order by c.seq desc) filter (where c.exp <> ''))[1] exp,
           (array_agg(c.chal order by c.seq desc) filter (where c.chal <> ''))[1] chal
    from coach c left join rk on rk.s = c.st where length(c.ph) = 10 group by c.ph
  ),
  oagg as (
    select o.ph,
           (array_agg(jsonb_build_object('st', o.st, 'j', o.j, 'lv', o.lv) order by coalesce(rk.r, 0) desc, o.seq desc) filter (where o.st <> ''))[1] best,
           (array_agg(o.age order by o.seq desc) filter (where o.age <> ''))[1] age,
           (array_agg(o.reason order by o.seq desc) filter (where o.reason <> ''))[1] reason
    from osp o left join rk on rk.s = o.st where length(o.ph) = 10 group by o.ph
  ),
  fin as (
    select b.ph, jsonb_strip_nulls(jsonb_build_object(
      'name', b.nm, 'phone', b.ph, 'email', b.em, 'city', b.city, 'lead_source', nullif(b.src, ''), 'tags', b.tags,
      'coach_webinar_year', c.yrs, 'coach_webinar_status', c.st, 'coach_experience', c.exp, 'coach_challenge', c.chal,
      'osp_webinar_status', o.best->>'st',
      'osp_webinar_date', to_char((o.best->>'j')::timestamp, 'YYYY-MM-DD'),
      'osp_minutes_watched', case when (o.best->>'lv')::timestamp >= (o.best->>'j')::timestamp
                                  then (extract(epoch from (o.best->>'lv')::timestamp - (o.best->>'j')::timestamp) / 60)::int::text end,
      'child_age_group', o.age, 'osp_reason', o.reason,
      'created_on', to_char((o.best->>'j')::timestamp, 'YYYY-MM-DD'))) row
    from base b left join cagg c on c.ph = b.ph left join oagg o on o.ph = b.ph
    where b.nm is not null
  )
  insert into private.pk_stage_leads (n, ph, row)
  select row_number() over (order by ph), ph, row from fin;
  get diagnostics v_n = row_count;
  return v_n;
end $$;

-- import rows from..to of private.pk_stage_leads into a business (set-based, quiet)
create or replace function private.pk_import_staged(p_tenant uuid, p_business uuid, p_from int, p_to int, p_label text)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare res jsonb; v_other uuid;
begin
  perform set_config('bizdock.quiet', '1', true);
  select s.id into v_other from public.lead_sources s where s.tenant_id = p_tenant and s.name = 'Other' limit 1;
  with r as (
    select s.ph, s.row d,
           nullif(trim(coalesce(s.row ->> 'name', '')), '') full_n,
           nullif(lower(trim(coalesce(s.row ->> 'email', ''))), '') em,
           nullif(trim(coalesce(s.row ->> 'city', '')), '') ct,
           nullif(trim(coalesce(s.row ->> 'lead_source', '')), '') sname,
           private.tag_list(s.row ->> 'tags') tg,
           coalesce((select jsonb_object_agg(k, v) from jsonb_each(s.row) x(k, v)
                     where k not in ('name', 'phone', 'email', 'city', 'lead_source', 'tags', 'created_on') and coalesce(trim(v #>> '{}'), '') <> ''), '{}') ex,
           case when coalesce(s.row ->> 'created_on', '') ~ '^\d{4}-\d{2}-\d{2}$' then ((s.row ->> 'created_on')::date + time '11:00') at time zone 'Asia/Kolkata' end created_on
    from private.pk_stage_leads s where s.n between p_from and p_to
  ),
  m as (
    select r.*, x.id lead_id
    from r left join lateral (
      select l.id from public.leads l
      where l.tenant_id = p_tenant and l.business_id = p_business and not l.is_archived
        and right(regexp_replace(l.phone, '\D', '', 'g'), 10) = r.ph
      order by l.created_at limit 1
    ) x on true
  ),
  upd as (
    update public.leads l set
      email = coalesce(nullif(l.email, ''), m.em),
      city = coalesce(nullif(l.city, ''), m.ct),
      extra = coalesce(l.extra, '{}') || m.ex,
      tags = (select coalesce(array_agg(distinct z), '{}') from unnest(coalesce(l.tags, '{}') || m.tg) z)
    from m where l.id = m.lead_id
    returning l.id
  ),
  ins as (
    insert into public.leads (tenant_id, business_id, first_name, last_name, phone, email, city, source_id, tags, extra, created_at)
    select p_tenant, p_business, split_part(m.full_n, ' ', 1), nullif(trim(substr(m.full_n, length(split_part(m.full_n, ' ', 1)) + 1)), ''),
           m.ph, m.em, m.ct,
           coalesce((select s.id from public.lead_sources s where s.tenant_id = p_tenant and lower(s.name) = lower(m.sname) limit 1), v_other),
           m.tg, m.ex, coalesce(m.created_on, now())
    from m where m.lead_id is null
    returning id
  ),
  act as (
    insert into public.lead_activities (tenant_id, lead_id, kind, note)
    select p_tenant, ins.id, 'imported', 'Imported (' || p_label || ')' from ins
    union all
    select p_tenant, upd.id, 'imported', 'Updated by an import (' || p_label || ')' from upd
    returning 1
  )
  select jsonb_build_object('created', (select count(*) from ins), 'updated', (select count(*) from upd), 'activities', (select count(*) from act)) into res;
  return res;
end $$;
revoke all on function private.pk_stage_build() from public, anon, authenticated;
revoke all on function private.pk_import_staged(uuid, uuid, int, int, text) from public, anon, authenticated;
