-- Meetings → "Create short link": <app>/<name> opens the meeting's link (a repeating meeting: the session on now, else the
-- next one). Once the meeting is over (a repeating one: its last session) the link stops working and the name is free again.
-- Names share one space with webinar links (<app>/<name>), so neither can take a name the other is using.
alter table public.meetings add column if not exists short_slug text;
create index if not exists meetings_short_slug on public.meetings (tenant_id, short_slug) where short_slug is not null;

-- a meeting (other than this one / its series) still using the name: not cancelled and not over yet
create or replace function private.meeting_slug_busy(p_tenant uuid, p_slug text, p_except_id uuid default null, p_except_series uuid default null)
 returns boolean language sql stable security definer set search_path to ''
as $$
  select exists (
    select 1 from public.meetings m
     where m.tenant_id = p_tenant and m.short_slug = lower(p_slug) and m.status <> 'cancelled'
       and ((m.meeting_date + m.end_time) at time zone 'Asia/Kolkata') > now()
       and (p_except_id is null or m.id <> p_except_id)
       and (p_except_series is null or m.series_id is distinct from p_except_series))
$$;

-- the meeting form's check while typing
create or replace function public.meeting_link_taken(p_tenant uuid, p_slug text, p_except_id uuid default null, p_except_series uuid default null)
 returns boolean language plpgsql stable security definer set search_path to ''
as $$
begin
  if not private.is_member(p_tenant) then return null; end if;
  return private.webinar_slug_reserved(lower(p_slug))
      or exists (select 1 from public.affiliate_links a where a.code = lower(p_slug))
      or exists (select 1 from public.webinars w where w.tenant_id = p_tenant and w.archived_at is null
                  and (w.slug = lower(p_slug) or w.wa_slug = lower(p_slug)))
      or private.meeting_slug_busy(p_tenant, lower(p_slug), p_except_id, p_except_series);
end $$;
revoke all on function public.meeting_link_taken(uuid, text, uuid, uuid) from public, anon;
grant execute on function public.meeting_link_taken(uuid, text, uuid, uuid) to authenticated;

-- checked when saved too: tidy the name, refuse one that's in use
create or replace function private.meeting_short_slug_check()
 returns trigger language plpgsql security definer set search_path to ''
as $$
begin
  new.short_slug := nullif(lower(trim(coalesce(new.short_slug, ''))), '');
  if new.short_slug is null then return new; end if;
  if new.short_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' or length(new.short_slug) not between 3 and 60 then
    raise exception 'Short link: use 3 to 60 small letters, numbers and dashes.';
  end if;
  if private.webinar_slug_reserved(new.short_slug)
     or exists (select 1 from public.affiliate_links a where a.code = new.short_slug)
     or exists (select 1 from public.webinars w where w.tenant_id = new.tenant_id and w.archived_at is null
                 and (w.slug = new.short_slug or w.wa_slug = new.short_slug))
     or private.meeting_slug_busy(new.tenant_id, new.short_slug, new.id, new.series_id) then
    raise exception 'The short link “%” is already used. Pick another name.', new.short_slug;
  end if;
  return new;
end $$;
drop trigger if exists meetings_short_slug on public.meetings;
create trigger meetings_short_slug before insert or update of short_slug on public.meetings
  for each row execute function private.meeting_short_slug_check();

-- public (no login): where <app>/<name> goes. null = no such meeting; {ended: true} = it's over
create or replace function public.meeting_link_open(p_tenant uuid, p_slug text)
 returns jsonb language plpgsql stable security definer set search_path to ''
as $$
declare m record; any_row boolean;
begin
  select exists (select 1 from public.meetings x where x.tenant_id = p_tenant and x.short_slug = lower(p_slug) and x.status <> 'cancelled') into any_row;
  if not any_row then return null; end if;
  select x.title, x.link, x.needs_registration, x.zoom_registration_url into m
    from public.meetings x
   where x.tenant_id = p_tenant and x.short_slug = lower(p_slug) and x.status <> 'cancelled'
     and ((x.meeting_date + x.end_time) at time zone 'Asia/Kolkata') > now()
   order by x.meeting_date, x.start_time limit 1;
  if not found then return jsonb_build_object('ended', true); end if;
  return jsonb_build_object('url', case when m.needs_registration and nullif(m.zoom_registration_url, '') is not null then m.zoom_registration_url else m.link end, 'title', m.title);
end $$;
revoke all on function public.meeting_link_open(uuid, text) from public;
grant execute on function public.meeting_link_open(uuid, text) to anon, authenticated;

-- webinar links can't take a name an open meeting is using
do $do$
declare def text := pg_get_functiondef('public.webinar_link_taken(uuid, text, uuid)'::regprocedure);
        anchor text := $a$and (w.slug = lower(p_slug) or w.wa_slug = lower(p_slug)));$a$;
begin
  if position('meeting_slug_busy' in def) > 0 then return; end if;
  if position(anchor in def) = 0 then raise exception 'webinar_link_taken: anchor not found'; end if;
  execute replace(def, anchor, $n$and (w.slug = lower(p_slug) or w.wa_slug = lower(p_slug)))
      or private.meeting_slug_busy(p_tenant, lower(p_slug));$n$);
end
$do$;
