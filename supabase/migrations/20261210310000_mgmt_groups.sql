-- Reports: course groups, one page each: Dark Meditation ('dm', the city events), Aadhyaa Shakti ('as', the episodes),
-- Advanced / high-ticket courses ('adv'), and 'other' = every course with no report of its own (now also not these three).
-- Same purchase rules as the other reports.
create or replace function private.mgmt_group_match(p_group text, p_name text, p_cg text)
returns boolean language sql immutable set search_path = '' as $$
  select case p_group
    when 'dm' then coalesce(p_name, '') ilike 'Dark Meditation%'
    when 'as' then coalesce(p_name, '') ~* '^\s*Aadhy[a]+\s+Shakti'
    when 'adv' then coalesce(p_name, '') in ('Advanced NLP: Neuro-Linguistic Programming Complete Masterclass', 'Advanced Law of Attraction & Manifestation Course',
                                             'Advanced Ho`oponopono Masterclass', 'The Manifest Anything Method | Advanced Law of Attraction & Manifestation Program',
                                             'The NLP Decode: 7 Day Framework to Reset Your Life', 'Advanced Art of Money Manifestation')
    when 'other' then not (private.mgmt_prog_match('ss', p_name, p_cg) or private.mgmt_prog_match('dmm', p_name, p_cg) or private.mgmt_prog_match('mog', p_name, p_cg)
                           or coalesce(p_cg, '') in ('Academy', 'Inner Circle') or coalesce(p_name, '') in ('VISION BOARD 2027', 'Power of Vision Board')
                           or coalesce(p_name, '') ilike 'MAA:%' or coalesce(p_name, '') ilike 'Dark Meditation%' or coalesce(p_name, '') ~* '^\s*Aadhy[a]+\s+Shakti'
                           or coalesce(p_name, '') in ('Advanced NLP: Neuro-Linguistic Programming Complete Masterclass', 'Advanced Law of Attraction & Manifestation Course',
                                             'Advanced Ho`oponopono Masterclass', 'The Manifest Anything Method | Advanced Law of Attraction & Manifestation Program',
                                             'The NLP Decode: 7 Day Framework to Reset Your Life', 'Advanced Art of Money Manifestation'))
    else false end
$$;

-- one row per buyer of the group: first purchase in the group, how many of its courses, amount; new = that was their first purchase from us;
-- src = the biggest thing they had before (Inner Circle, MAA, Sampann Sadhana, Magic of Gratitude, 21 Days, other, new);
-- after_* = bought it after their first purchase in the group
create or replace function private.mgmt_group_people(p_tenant uuid, p_group text)
returns table (lead_id uuid, first_d date, courses int, amount numeric, is_new boolean, src text,
               after_ss boolean, after_maa boolean, after_ic boolean, after_mog boolean, names text)
language sql stable security definer set search_path = '' as $$
  with real as (
    select pu.lead_id, pu.purchase_date d, coalesce(pu.total_amount, 0) amount, pr.name, pr.course_group,
           private.mgmt_group_match(p_group, pr.name, pr.course_group) g
      from public.purchases pu join public.products pr on pr.id = pu.product_id
     where pu.tenant_id = p_tenant and pu.status = 'active' and coalesce(pu.access_kind, 'course') = 'course'
       and coalesce(pu.notes, '') not ilike 'Included free on TagMango%' and pu.tm_revoked_at is null and pu.lead_id is not null),
  gp as (select r.lead_id, min(r.d) first_d, count(distinct r.name)::int courses, sum(r.amount) amount, string_agg(distinct r.name, ', ') names
           from real r where r.g group by r.lead_id),
  x as (
    select gp.lead_id,
           bool_or(r.d < gp.first_d) any_before,
           bool_or(r.d < gp.first_d and (r.course_group = 'Inner Circle' or r.name ilike 'Inner Circle%')) ic_b,
           bool_or(r.d < gp.first_d and r.course_group = 'Academy') maa_b,
           bool_or(r.d < gp.first_d and private.mgmt_prog_match('ss', r.name, r.course_group)) ss_b,
           bool_or(r.d < gp.first_d and private.mgmt_prog_match('mog', r.name, r.course_group)) mog_b,
           bool_or(r.d < gp.first_d and private.mgmt_prog_match('dmm', r.name, r.course_group)) dmm_b,
           bool_or(r.d > gp.first_d and private.mgmt_prog_match('ss', r.name, r.course_group)) ss_a,
           bool_or(r.d > gp.first_d and r.course_group = 'Academy') maa_a,
           bool_or(r.d > gp.first_d and (r.course_group = 'Inner Circle' or r.name ilike 'Inner Circle%')) ic_a,
           bool_or(r.d > gp.first_d and private.mgmt_prog_match('mog', r.name, r.course_group)) mog_a
      from gp join real r on r.lead_id = gp.lead_id and not r.g group by gp.lead_id),
  sic as (
    select s.lead_id, min(s.start_date) sd from public.subscriptions s join public.subscription_plans sp on sp.id = s.plan_id
     where s.tenant_id = p_tenant and s.cancelled_at is null and sp.name ilike 'Inner Circle%' group by s.lead_id)
  select gp.lead_id, gp.first_d, gp.courses, gp.amount,
         not coalesce(x.any_before, false) and not coalesce(sic.sd < gp.first_d, false),
         case when coalesce(x.ic_b, false) or coalesce(sic.sd < gp.first_d, false) then 'ic' when x.maa_b then 'maa' when x.ss_b then 'ss'
              when x.mog_b then 'mog' when x.dmm_b then 'dmm' when x.any_before then 'other' else 'new' end,
         coalesce(x.ss_a, false), coalesce(x.maa_a, false), coalesce(x.ic_a, false) or coalesce(sic.sd > gp.first_d, false), coalesce(x.mog_a, false), gp.names
    from gp left join x on x.lead_id = gp.lead_id left join sic on sic.lead_id = gp.lead_id
$$;
revoke all on function private.mgmt_group_people(uuid, text) from public, anon, authenticated;

-- one row per course of the group and buyer (for the course-by-course table)
create or replace function private.mgmt_group_rows(p_tenant uuid, p_group text)
returns table (product text, lead_id uuid, d date, amount numeric, is_new boolean)
language sql stable security definer set search_path = '' as $$
  with real as (
    select pu.lead_id, pu.purchase_date, coalesce(pu.total_amount, 0) amount, pr.name, pr.course_group
      from public.purchases pu join public.products pr on pr.id = pu.product_id
     where pu.tenant_id = p_tenant and pu.status = 'active' and coalesce(pu.access_kind, 'course') = 'course'
       and coalesce(pu.notes, '') not ilike 'Included free on TagMango%' and pu.tm_revoked_at is null and pu.lead_id is not null),
  firsts as (select r.lead_id, min(r.purchase_date) f from real r group by r.lead_id)
  select r.name, r.lead_id, min(r.purchase_date), sum(r.amount), min(r.purchase_date) <= min(f.f)
    from real r join firsts f on f.lead_id = r.lead_id
   where private.mgmt_group_match(p_group, r.name, r.course_group)
   group by r.name, r.lead_id
$$;
revoke all on function private.mgmt_group_rows(uuid, text) from public, anon, authenticated;

create or replace function public.mgmt_group(p_tenant uuid, p_group text)
returns jsonb
language plpgsql stable security definer set search_path = '' set statement_timeout to '30s' as $$
declare res jsonb;
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  with pp as (select * from private.mgmt_group_people(p_tenant, p_group)),
  x as (select * from private.mgmt_group_rows(p_tenant, p_group))
  select jsonb_build_object(
    'today', current_date,
    'people', (select count(*) from pp), 'new', (select count(*) from pp where is_new), 'old', (select count(*) from pp where not is_new),
    'repeat', (select count(*) from pp where courses > 1), 'revenue', (select coalesce(sum(amount), 0) from pp),
    'src', (select jsonb_object_agg(s.k, (select count(*) from pp where pp.src = s.k)) from unnest(array['ic', 'maa', 'ss', 'mog', 'dmm', 'other', 'new']) s(k)),
    'after', jsonb_build_object('ss', (select count(*) from pp where after_ss), 'maa', (select count(*) from pp where after_maa),
                                'ic', (select count(*) from pp where after_ic), 'mog', (select count(*) from pp where after_mog),
                                'any', (select count(*) from pp where after_ss or after_maa or after_ic or after_mog)),
    'new_after', (select count(*) from pp where is_new and (after_ss or after_maa or after_ic or after_mog)),
    'courses', coalesce((select jsonb_agg(c order by c.first desc) from (
        select x.product name, count(*) buyers, count(*) filter (where x.is_new) new, count(*) filter (where not x.is_new) old,
               sum(x.amount) revenue, count(*) filter (where x.amount = 0) free, min(x.d) first, max(x.d) last
          from x group by x.product) c), '[]'::jsonb))
    into res;
  return res;
end $$;
revoke all on function public.mgmt_group(uuid, text) from public, anon;
grant execute on function public.mgmt_group(uuid, text) to authenticated;

-- people list: kind 'group', p_a = dm | as | adv | other, p_b = all | new | old | repeat | src:<x> | after:<ss|maa|ic|mog|any> | new_after
do $$
declare d text;
begin
  d := pg_get_functiondef('public.mgmt_report_people(uuid,text,text,text,date,date)'::regprocedure);
  if position('mgmt_group_people' in d) = 0 then
    d := replace(d, E'    union all\n    select g.lead_id, g.d, g.amount, case when g.is_new',
                    E'    union all\n'
                 || E'    select gq.lead_id, gq.first_d, gq.amount,\n'
                 || E'           case when gq.is_new then ''First purchase from us'' else case gq.src when ''ic'' then ''Had Inner Circle'' when ''maa'' then ''Had MAA'' when ''ss'' then ''Had Sampann Sadhana''\n'
                 || E'             when ''mog'' then ''Had Magic of Gratitude'' when ''dmm'' then ''Had 21 Days'' else ''Had other courses'' end end\n'
                 || E'             || coalesce('' · later bought: '' || nullif(concat_ws('', '', case when gq.after_ss then ''Sampann Sadhana'' end, case when gq.after_mog then ''Magic of Gratitude'' end,\n'
                 || E'                case when gq.after_maa then ''MAA'' end, case when gq.after_ic then ''Inner Circle'' end), ''''), '''') || '' · '' || gq.names\n'
                 || E'      from private.mgmt_group_people(p_tenant, p_a) gq\n'
                 || E'     where p_kind = ''group'' and (\n'
                 || E'           p_b = ''all'' or (p_b = ''new'' and gq.is_new) or (p_b = ''old'' and not gq.is_new) or (p_b = ''repeat'' and gq.courses > 1)\n'
                 || E'        or (p_b like ''src:%'' and gq.src = substring(p_b from 5))\n'
                 || E'        or (p_b = ''after:ss'' and gq.after_ss) or (p_b = ''after:maa'' and gq.after_maa) or (p_b = ''after:ic'' and gq.after_ic) or (p_b = ''after:mog'' and gq.after_mog)\n'
                 || E'        or (p_b = ''after:any'' and (gq.after_ss or gq.after_maa or gq.after_ic or gq.after_mog))\n'
                 || E'        or (p_b = ''new_after'' and gq.is_new and (gq.after_ss or gq.after_maa or gq.after_ic or gq.after_mog)))\n'
                 || E'    union all\n    select g.lead_id, g.d, g.amount, case when g.is_new');
    if position('mgmt_group_people' in d) = 0 then raise exception 'mgmt_report_people: text not found'; end if;
    execute d;
  end if;
end $$;
