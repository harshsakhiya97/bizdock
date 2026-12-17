-- Amiett: on check-out, a WhatsApp summary of the day's tasks (Interakt template "checkout_task_summary").
-- A member's goes to their team lead(s) (no lead: the Owner); a team lead's goes to the Owner.
-- Only for workspaces with the 'checkout-task-summary' flag.

update public.tenants set extra_pages = array_append(coalesce(extra_pages, '{}'), 'checkout-task-summary')
 where id = 'a9bcb05d-64c1-4037-8812-e659303ae35e' and not ('checkout-task-summary' = any(coalesce(extra_pages, '{}')));

-- one person's day: done (marked done that day) and pending (open / sent back, due that day or earlier), as one-line lists
create or replace function private.task_summary_parts(p_member uuid, p_day date,
  out done_n int, out done_txt text, out pend_n int, out pend_txt text)
language sql stable security definer set search_path = '' as $$
  with d as (
    select row_number() over (order by t.submitted_at) n, t.title from public.work_tasks t
     where t.assigned_to = p_member and t.status in ('verified', 'submitted')
       and (t.submitted_at at time zone 'Asia/Kolkata')::date = p_day
  ), p as (
    select row_number() over (order by t.due_on, t.created_at) n, t.title, t.due_on from public.work_tasks t
     where t.assigned_to = p_member and t.status in ('open', 'sent_back') and t.due_on <= p_day
  )
  select (select count(*)::int from d),
         coalesce(left((select string_agg(n || '. ' || regexp_replace(title, '\s+', ' ', 'g'), ' · ' order by n) from d), 900), 'None'),
         (select count(*)::int from p),
         coalesce(left((select string_agg(n || '. ' || regexp_replace(title, '\s+', ' ', 'g') || case when due_on < p_day then ' (overdue)' else '' end, ' · ' order by n) from p), 900), 'None')
$$;

-- send one summary (Interakt, through pg_net) and log it
create or replace function private.send_task_summary(p_tenant uuid, p_member uuid, p_phone text, p_to_name text, p_at timestamptz default now())
returns void language plpgsql security definer set search_path = '' as $$
declare
  cfg jsonb; ph text; who text; s record; vals text[]; body text;
  tpl constant text := 'checkout_task_summary';
begin
  select config into cfg from public.integrations where tenant_id = p_tenant and provider = 'whatsapp' and is_enabled and config->>'vendor' = 'interakt';
  ph := regexp_replace(coalesce(p_phone, ''), '\D', '', 'g');
  if cfg is null or length(ph) < 10 then return; end if;
  ph := right(ph, 10);
  select coalesce(nullif(trim(p.full_name), ''), 'A team member') into who
    from public.tenant_members m left join public.profiles p on p.id = m.user_id where m.id = p_member;
  select * into s from private.task_summary_parts(p_member, (p_at at time zone 'Asia/Kolkata')::date);
  vals := array[
    coalesce(nullif(trim(p_to_name), ''), 'there'),
    who,
    to_char(p_at at time zone 'Asia/Kolkata', 'FMDD Mon YYYY, FMHH12:MI ') || lower(to_char(p_at at time zone 'Asia/Kolkata', 'am')),
    s.done_n::text, s.done_txt, s.pend_n::text, s.pend_txt];
  body := format(E'Hello %s,\n\n%s has checked out for %s.\n\nCompleted tasks (%s): %s\n\nPending tasks (%s): %s', vals[1], vals[2], vals[3], vals[4], vals[5], vals[6], vals[7]);
  perform net.http_post(
    url := 'https://api.interakt.ai/v1/public/message/',
    body := jsonb_build_object('countryCode', '+91', 'phoneNumber', ph, 'type', 'Template', 'callbackData', 'checkout-summary',
      'template', jsonb_build_object('name', tpl, 'languageCode', 'en', 'bodyValues', to_jsonb(vals))),
    headers := jsonb_build_object('Authorization', 'Basic ' || regexp_replace(trim(cfg->>'api_key'), '^Basic\s+', ''), 'Content-Type', 'application/json'),
    timeout_milliseconds := 30000);
  insert into public.whatsapp_logs (tenant_id, direction, phone, template, params, body, source, status, sent_by)
  values (p_tenant, 'out', ph, tpl, to_jsonb(vals), body, 'app', 'sent', p_member);
end $$;

-- called by the app after a check-out: sends the caller's summary; returns how many were sent
create or replace function public.checkout_task_summary(p_tenant uuid)
returns int language plpgsql security definer set search_path = '' as $$
declare
  me uuid := private.my_member_id(p_tenant);
  at timestamptz; leads_any boolean; n int := 0; r record;
begin
  if me is null or not exists (select 1 from public.tenants where id = p_tenant and 'checkout-task-summary' = any(coalesce(extra_pages, '{}'))) then return 0; end if;
  -- the Owner (and our support team) send nothing
  if exists (select 1 from public.tenant_members m left join public.roles ro on ro.id = m.role_id where m.id = me and (m.is_support or ro.level <= 1)) then return 0; end if;
  select coalesce(a.check_out, now()) into at from public.attendance a where a.member_id = me and a.work_date = private.today_in(p_tenant);
  leads_any := exists (select 1 from public.work_team_members w where w.member_id = me and w.is_lead and w.retired_at is null)
            or exists (select 1 from public.tenant_members m where m.id = me and m.is_team_lead);
  for r in
    with leads as (
      select distinct l.member_id id from public.work_team_members mine
        join public.work_team_members l on l.team_id = mine.team_id and l.is_lead and l.retired_at is null and l.member_id <> me
       where mine.member_id = me and mine.retired_at is null and not leads_any
    ), owners as (
      select m.id from public.tenant_members m join public.roles ro on ro.id = m.role_id
       where m.tenant_id = p_tenant and m.status = 'active' and not m.is_support and ro.level = 1
    ), whom as (
      select id from leads
      union select id from owners where leads_any or not exists (select 1 from leads)
    )
    select m.id, p.full_name, p.phone from whom w join public.tenant_members m on m.id = w.id and m.status = 'active'
      left join public.profiles p on p.id = m.user_id
  loop
    if coalesce(r.phone, '') <> '' then
      perform private.send_task_summary(p_tenant, me, r.phone, r.full_name, coalesce(at, now()));
      n := n + 1;
    end if;
  end loop;
  return n;
end $$;

revoke all on function public.checkout_task_summary(uuid) from public, anon;
grant execute on function public.checkout_task_summary(uuid) to authenticated;
revoke all on function private.send_task_summary(uuid, uuid, text, text, timestamptz) from public, anon, authenticated;
revoke all on function private.task_summary_parts(uuid, date) from public, anon, authenticated;
