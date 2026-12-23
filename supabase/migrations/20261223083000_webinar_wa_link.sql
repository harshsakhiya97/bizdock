-- WhatsApp of a webinar: a WA Group or a WA Channel (wa_kind; to BizDock both are just a link), and for "Day 1's
-- people only" / "Day 1's people + new registrations" one link for the whole webinar (wa_link) instead of one per date.
-- The WhatsApp short link (<app>/<wa_slug>) opens it.

alter table public.webinars add column if not exists wa_kind text not null default 'group';
do $$ begin
  alter table public.webinars add constraint webinars_wa_kind_check check (wa_kind in ('group', 'channel'));
exception when duplicate_object then null; end $$;
alter table public.webinars add column if not exists wa_link text;
do $$ begin
  alter table public.webinars add constraint webinars_wa_link_check
    check (wa_link is null or wa_link ~* '^https://(chat\.whatsapp\.com/[A-Za-z0-9]+|(www\.)?whatsapp\.com/channel/[A-Za-z0-9]+)');
exception when duplicate_object then null; end $$;

-- a date's link may be a WhatsApp channel too (wider check: every link allowed before still is)
alter table public.webinar_groups drop constraint if exists webinar_groups_invite_link_check;
alter table public.webinar_groups add constraint webinar_groups_invite_link_check
  check (invite_link ~* '^https://(chat\.whatsapp\.com/[A-Za-z0-9]+|(www\.)?whatsapp\.com/channel/[A-Za-z0-9]+)');

create or replace function public.webinar_link_open(p_tenant uuid, p_slug text)
returns text
language plpgsql
stable
security definer
set search_path to ''
as $function$
declare
  w public.webinars;
  v text;
  d date;
  cut interval;
begin
  select * into w from public.webinars
   where tenant_id = p_tenant and archived_at is null and (slug = lower(p_slug) or wa_slug = lower(p_slug)) limit 1;
  if w.id is null then return null; end if;
  if w.slug = lower(p_slug) then
    select e.meeting_link into v from public.events e
     where e.webinar_id = w.id and not e.is_cancelled
       and ((e.event_date + coalesce(e.end_time, e.start_time)) at time zone 'Asia/Kolkata') > now()
     order by e.event_date, e.start_time limit 1;
    return v;
  end if;
  -- the same people on every date: the webinar's one WhatsApp group / channel
  if w.reg_mode in ('day1', 'carry') and coalesce(btrim(w.wa_link), '') <> '' then
    return btrim(w.wa_link);
  end if;
  if w.reg_mode = 'day1' then
    select e.event_date into d from public.events e
     where e.webinar_id = w.id and not e.is_cancelled
     order by e.event_date, e.start_time limit 1;
    if d is null then return null; end if;
    select g.invite_link into v from public.webinar_groups g where g.webinar_id = w.id and g.group_date = d;
    return v;
  end if;
  cut := make_interval(mins => coalesce(w.reg_close_minutes, 15));
  select e.event_date into d from public.events e
   where e.webinar_id = w.id and not e.is_cancelled and ((e.event_date + e.start_time) at time zone 'Asia/Kolkata') - cut > now()
   order by e.event_date, e.start_time limit 1;
  if d is null then
    select g.invite_link into v from public.webinar_groups g
     where g.webinar_id = w.id and g.group_date >= (now() at time zone 'Asia/Kolkata')::date
       and g.group_date > coalesce((select max(e.event_date) from public.events e where e.webinar_id = w.id and not e.is_cancelled
                                     and ((e.event_date + e.start_time) at time zone 'Asia/Kolkata') - cut <= now()), '-infinity'::date)
     order by g.group_date limit 1;
    return v;
  end if;
  select g.invite_link into v from public.webinar_groups g where g.webinar_id = w.id and g.group_date = d;
  return v;
end $function$;
