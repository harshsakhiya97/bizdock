-- QR Code Manager (Pride first; opt-in page /qr-codes): dynamic QR codes. Every QR prints a permanent short link
-- <app>/q/<qr_id>; only the destination behind it changes.
--   permanent QR: its own destination (brochures, banners; tracking copies by source)
--   reusable QR: free until an assignment gives it a destination for a start–end window, free again after it
-- Access: module qr_codes (view / add / edit / delete). Nothing is ever deleted: delete = archived_at.
create table if not exists public.qr_settings (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  base_url text,                       -- the app's address the QR prints (null = the address the page is opened at)
  brand_name text not null default 'Pride Computer Education',
  primary_color text not null default '#1E4FD8',
  logo_url text,
  fallback_url text check (fallback_url is null or fallback_url ~* '^https?://'),
  contact_text text not null default 'Please contact the organiser.',
  id_prefix text not null default 'A' check (id_prefix ~ '^[A-Za-z]{0,4}$'),
  next_number int not null default 1,
  default_minutes int not null default 60 check (default_minutes between 1 and 100000),
  timezone text not null default 'Asia/Kolkata',
  updated_at timestamptz not null default now()
);

create table if not exists public.qr_assignments (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  name text,
  destination_url text not null check (destination_url ~* '^https?://'),
  starts_at timestamptz not null default now(),
  ends_at timestamptz,
  status text not null default 'scheduled' check (status in ('scheduled', 'active', 'ended', 'released')),
  created_by uuid references public.tenant_members(id) on delete set null,
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  check (ends_at is null or ends_at > starts_at)
);
create index if not exists qr_assignments_tenant_idx on public.qr_assignments (tenant_id, status, starts_at desc);

create table if not exists public.qr_codes (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  qr_id text not null,
  qr_type text not null default 'reusable' check (qr_type in ('permanent', 'reusable')),
  label text,
  source text,
  batch_name text,
  destination_url text check (destination_url is null or destination_url ~* '^https?://'),
  ends_at timestamptz,                 -- permanent: optional end
  assignment_id uuid references public.qr_assignments(id) on delete set null,
  scan_count int not null default 0,
  last_scanned_at timestamptz,
  created_by uuid references public.tenant_members(id) on delete set null,
  created_at timestamptz not null default now(),
  archived_at timestamptz,
  unique (tenant_id, qr_id)
);
create index if not exists qr_codes_assignment_idx on public.qr_codes (assignment_id) where assignment_id is not null;
create index if not exists qr_codes_tenant_idx on public.qr_codes (tenant_id, qr_type) where archived_at is null;

create table if not exists public.qr_scans (
  id bigserial primary key,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  qr_code_id uuid references public.qr_codes(id) on delete set null,
  qr_id text not null,
  assignment_id uuid,
  scanned_at timestamptz not null default now(),
  was_active boolean not null default false,
  destination_at_scan text,
  user_agent text
);
create index if not exists qr_scans_tenant_idx on public.qr_scans (tenant_id, scanned_at desc);
create index if not exists qr_scans_code_idx on public.qr_scans (qr_code_id, scanned_at desc);

create table if not exists public.qr_assignment_history (
  id bigserial primary key,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  assignment_id uuid references public.qr_assignments(id) on delete set null,
  qr_code_id uuid references public.qr_codes(id) on delete set null,
  qr_id text,
  destination_url text,
  released_at timestamptz not null default now(),
  released_by text not null check (released_by in ('auto-expiry', 'manual'))
);
create index if not exists qr_assignment_history_idx on public.qr_assignment_history (tenant_id, released_at desc);

create table if not exists public.qr_destination_history (
  id bigserial primary key,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  qr_code_id uuid references public.qr_codes(id) on delete set null,
  assignment_id uuid references public.qr_assignments(id) on delete set null,
  old_url text,
  new_url text,
  changed_by uuid references public.tenant_members(id) on delete set null,
  changed_at timestamptz not null default now()
);
create index if not exists qr_destination_history_idx on public.qr_destination_history (qr_code_id, changed_at desc);

alter table public.qr_settings enable row level security;
alter table public.qr_assignments enable row level security;
alter table public.qr_codes enable row level security;
alter table public.qr_scans enable row level security;
alter table public.qr_assignment_history enable row level security;
alter table public.qr_destination_history enable row level security;
-- read only through RLS; every change goes through the functions below
create policy "qr_settings: read" on public.qr_settings for select to authenticated using (private.has_permission(tenant_id, 'qr_codes', 'view'));
create policy "qr_assignments: read" on public.qr_assignments for select to authenticated using (private.has_permission(tenant_id, 'qr_codes', 'view'));
create policy "qr_codes: read" on public.qr_codes for select to authenticated using (private.has_permission(tenant_id, 'qr_codes', 'view'));
create policy "qr_scans: read" on public.qr_scans for select to authenticated using (private.has_permission(tenant_id, 'qr_codes', 'view'));
create policy "qr_assignment_history: read" on public.qr_assignment_history for select to authenticated using (private.has_permission(tenant_id, 'qr_codes', 'view'));
create policy "qr_destination_history: read" on public.qr_destination_history for select to authenticated using (private.has_permission(tenant_id, 'qr_codes', 'view'));

create or replace function private.qr_can(p_tenant uuid, p_action text) returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.has_permission(p_tenant, 'qr_codes', p_action) then raise exception 'You don’t have access to change QR codes.'; end if;
end $$;
create or replace function private.qr_member(p_tenant uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  select id from public.tenant_members where tenant_id = p_tenant and user_id = auth.uid() limit 1
$$;
create or replace function private.qr_url_ok(p text) returns boolean language sql immutable as $$
  select p ~* '^https?://[^\s]+$' and p !~* '^(javascript|data|file|vbscript):'
$$;

-- settings (made with defaults on first use)
create or replace function public.qr_settings_get(p_tenant uuid) returns public.qr_settings
language plpgsql security definer set search_path = '' as $$
declare s public.qr_settings;
begin
  if not private.has_permission(p_tenant, 'qr_codes', 'view') then raise exception 'Not allowed.'; end if;
  insert into public.qr_settings (tenant_id) values (p_tenant) on conflict do nothing;
  select * into s from public.qr_settings where tenant_id = p_tenant;
  return s;
end $$;

create or replace function public.qr_settings_save(p_tenant uuid, p jsonb) returns public.qr_settings
language plpgsql security definer set search_path = '' as $$
declare s public.qr_settings;
begin
  perform private.qr_can(p_tenant, 'edit');
  if coalesce(p ->> 'fallback_url', '') <> '' and not private.qr_url_ok(p ->> 'fallback_url') then raise exception 'The fallback link must start with http:// or https://'; end if;
  insert into public.qr_settings (tenant_id) values (p_tenant) on conflict do nothing;
  update public.qr_settings set
    base_url = nullif(btrim(coalesce(p ->> 'base_url', base_url, '')), ''),
    brand_name = coalesce(nullif(btrim(p ->> 'brand_name'), ''), brand_name),
    primary_color = coalesce(nullif(btrim(p ->> 'primary_color'), ''), primary_color),
    logo_url = case when p ? 'logo_url' then nullif(btrim(p ->> 'logo_url'), '') else logo_url end,
    fallback_url = case when p ? 'fallback_url' then nullif(btrim(p ->> 'fallback_url'), '') else fallback_url end,
    contact_text = coalesce(nullif(btrim(p ->> 'contact_text'), ''), contact_text),
    id_prefix = case when p ? 'id_prefix' then btrim(p ->> 'id_prefix') else id_prefix end,
    default_minutes = coalesce(nullif(p ->> 'default_minutes', '')::int, default_minutes),
    timezone = coalesce(nullif(btrim(p ->> 'timezone'), ''), timezone),
    updated_at = now()
  where tenant_id = p_tenant
  returning * into s;
  return s;
end $$;

-- new QRs: p_count of a type, numbered from the settings' next number (A0001…); permanent ones get the destination
create or replace function public.qr_generate(p_tenant uuid, p_count int, p_type text, p_batch text default null,
  p_label text default null, p_sources text[] default null, p_destination text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s public.qr_settings; v_from int; i int; v_n int; v_ids uuid[] := '{}'; v_id uuid; v_qr text; v_member uuid := private.qr_member(p_tenant);
begin
  perform private.qr_can(p_tenant, 'add');
  if p_type not in ('permanent', 'reusable') then raise exception 'Pick permanent or reusable.'; end if;
  v_n := greatest(coalesce(array_length(p_sources, 1), 0), coalesce(p_count, 0));
  if v_n < 1 or v_n > 2000 then raise exception 'Make 1 to 2,000 QR codes at a time.'; end if;
  if p_type = 'permanent' and coalesce(p_destination, '') <> '' and not private.qr_url_ok(p_destination) then raise exception 'The link must start with http:// or https://'; end if;
  insert into public.qr_settings (tenant_id) values (p_tenant) on conflict do nothing;
  select * into s from public.qr_settings where tenant_id = p_tenant for update;
  v_from := s.next_number;
  for i in 0 .. v_n - 1 loop
    v_qr := upper(s.id_prefix) || lpad((v_from + i)::text, 4, '0');
    insert into public.qr_codes (tenant_id, qr_id, qr_type, label, source, batch_name, destination_url, created_by)
    values (p_tenant, v_qr, p_type, nullif(btrim(coalesce(p_label, '')), ''), nullif(btrim(coalesce(p_sources[i + 1], '')), ''),
            nullif(btrim(coalesce(p_batch, '')), ''), case when p_type = 'permanent' then nullif(btrim(coalesce(p_destination, '')), '') end, v_member)
    returning id into v_id;
    v_ids := v_ids || v_id;
  end loop;
  update public.qr_settings set next_number = v_from + v_n, updated_at = now() where tenant_id = p_tenant;
  return jsonb_build_object('made', v_n, 'from', upper(s.id_prefix) || lpad(v_from::text, 4, '0'), 'to', upper(s.id_prefix) || lpad((v_from + v_n - 1)::text, 4, '0'), 'ids', to_jsonb(v_ids));
end $$;

-- edit one QR: label, source, batch, type, and (permanent) destination / end; the destination change is kept in history
create or replace function public.qr_update(p_id uuid, p jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare q public.qr_codes; v_url text;
begin
  select * into q from public.qr_codes where id = p_id;
  if q.id is null then raise exception 'QR code not found.'; end if;
  perform private.qr_can(q.tenant_id, 'edit');
  if p ? 'destination_url' then
    v_url := nullif(btrim(p ->> 'destination_url'), '');
    if v_url is not null and not private.qr_url_ok(v_url) then raise exception 'The link must start with http:// or https://'; end if;
    if v_url is distinct from q.destination_url then
      insert into public.qr_destination_history (tenant_id, qr_code_id, old_url, new_url, changed_by)
      values (q.tenant_id, q.id, q.destination_url, v_url, private.qr_member(q.tenant_id));
    end if;
  end if;
  if (p ->> 'qr_type') = 'reusable' and q.qr_type = 'permanent' then v_url := null; end if;
  update public.qr_codes set
    label = case when p ? 'label' then nullif(btrim(p ->> 'label'), '') else label end,
    source = case when p ? 'source' then nullif(btrim(p ->> 'source'), '') else source end,
    batch_name = case when p ? 'batch_name' then nullif(btrim(p ->> 'batch_name'), '') else batch_name end,
    qr_type = coalesce(nullif(p ->> 'qr_type', ''), qr_type),
    destination_url = case when p ? 'destination_url' or (p ->> 'qr_type') = 'reusable' then v_url else destination_url end,
    ends_at = case when p ? 'ends_at' then nullif(p ->> 'ends_at', '')::timestamptz else ends_at end,
    -- a QR made permanent leaves its assignment
    assignment_id = case when (p ->> 'qr_type') = 'permanent' then null else assignment_id end
  where id = p_id;
  if (p ->> 'qr_type') = 'permanent' and q.assignment_id is not null then
    insert into public.qr_assignment_history (tenant_id, assignment_id, qr_code_id, qr_id, released_by)
    values (q.tenant_id, q.assignment_id, q.id, q.qr_id, 'manual');
  end if;
end $$;

-- delete (archive) QRs: they stop working and leave the lists; nothing is removed
create or replace function public.qr_archive(p_tenant uuid, p_ids uuid[]) returns int
language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  perform private.qr_can(p_tenant, 'delete');
  update public.qr_codes set archived_at = now(), assignment_id = null where tenant_id = p_tenant and id = any(p_ids) and archived_at is null;
  get diagnostics n = row_count;
  return n;
end $$;

-- assign a destination to reusable QRs for a window; a QR busy in another assignment is skipped, or taken from it (override)
create or replace function public.qr_assign(p_tenant uuid, p_ids uuid[], p_url text, p_starts timestamptz, p_ends timestamptz,
  p_name text default null, p_override boolean default false) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare a uuid; n int; v_skip int; v_taken int := 0; v_starts timestamptz := coalesce(p_starts, now());
begin
  perform private.qr_can(p_tenant, 'edit');
  if not private.qr_url_ok(coalesce(p_url, '')) then raise exception 'The link must start with http:// or https://'; end if;
  if p_ends is not null and p_ends <= v_starts then raise exception 'The end must be after the start.'; end if;
  if p_ends is not null and p_ends <= now() then raise exception 'The end time has already passed.'; end if;
  -- lock the picked QRs so two assigns can't take the same QR
  perform 1 from public.qr_codes where tenant_id = p_tenant and id = any(p_ids) for update;
  select count(*) into v_skip from public.qr_codes
   where tenant_id = p_tenant and id = any(p_ids) and archived_at is null and qr_type = 'reusable' and assignment_id is not null;
  if p_override and v_skip > 0 then
    insert into public.qr_assignment_history (tenant_id, assignment_id, qr_code_id, qr_id, destination_url, released_by)
    select q.tenant_id, q.assignment_id, q.id, q.qr_id, x.destination_url, 'manual'
      from public.qr_codes q join public.qr_assignments x on x.id = q.assignment_id
     where q.tenant_id = p_tenant and q.id = any(p_ids) and q.archived_at is null and q.qr_type = 'reusable';
    update public.qr_codes set assignment_id = null
     where tenant_id = p_tenant and id = any(p_ids) and archived_at is null and qr_type = 'reusable' and assignment_id is not null;
    v_taken := v_skip; v_skip := 0;
  end if;
  insert into public.qr_assignments (tenant_id, name, destination_url, starts_at, ends_at, status, created_by)
  values (p_tenant, nullif(btrim(coalesce(p_name, '')), ''), btrim(p_url), v_starts, p_ends,
          case when v_starts <= now() then 'active' else 'scheduled' end, private.qr_member(p_tenant))
  returning id into a;
  update public.qr_codes set assignment_id = a
   where tenant_id = p_tenant and id = any(p_ids) and archived_at is null and qr_type = 'reusable' and assignment_id is null;
  get diagnostics n = row_count;
  if n = 0 then update public.qr_assignments set status = 'released', finished_at = now() where id = a; end if;
  -- assignments left with no QR (all taken by override) are finished
  update public.qr_assignments x set status = 'released', finished_at = now()
   where x.tenant_id = p_tenant and x.status in ('scheduled', 'active') and x.id <> a
     and not exists (select 1 from public.qr_codes q where q.assignment_id = x.id);
  return jsonb_build_object('assignment_id', a, 'assigned', n, 'skipped', v_skip + (select count(*) from public.qr_codes where tenant_id = p_tenant and id = any(p_ids) and (archived_at is not null or qr_type = 'permanent')), 'taken', v_taken);
end $$;

-- change an assignment: destination, start, end (all its QRs at once)
create or replace function public.qr_assignment_update(p_id uuid, p jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare x public.qr_assignments; v_url text; v_starts timestamptz; v_ends timestamptz;
begin
  select * into x from public.qr_assignments where id = p_id;
  if x.id is null then raise exception 'Assignment not found.'; end if;
  perform private.qr_can(x.tenant_id, 'edit');
  if x.status not in ('scheduled', 'active') then raise exception 'This assignment has already ended.'; end if;
  v_url := coalesce(nullif(btrim(p ->> 'destination_url'), ''), x.destination_url);
  if not private.qr_url_ok(v_url) then raise exception 'The link must start with http:// or https://'; end if;
  v_starts := case when p ? 'starts_at' then coalesce(nullif(p ->> 'starts_at', '')::timestamptz, now()) else x.starts_at end;
  v_ends := case when p ? 'ends_at' then nullif(p ->> 'ends_at', '')::timestamptz else x.ends_at end;
  if v_ends is not null and v_ends <= v_starts then raise exception 'The end must be after the start.'; end if;
  if v_url is distinct from x.destination_url then
    insert into public.qr_destination_history (tenant_id, assignment_id, old_url, new_url, changed_by)
    values (x.tenant_id, x.id, x.destination_url, v_url, private.qr_member(x.tenant_id));
  end if;
  update public.qr_assignments set destination_url = v_url, starts_at = v_starts, ends_at = v_ends,
         name = case when p ? 'name' then nullif(btrim(p ->> 'name'), '') else name end,
         status = case when v_starts <= now() then 'active' else 'scheduled' end
   where id = p_id;
  perform private.qr_release_due();
end $$;

-- release QRs now: a whole assignment (p_assignment) or some QRs (p_ids)
create or replace function public.qr_release(p_tenant uuid, p_assignment uuid default null, p_ids uuid[] default null) returns int
language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  perform private.qr_can(p_tenant, 'edit');
  insert into public.qr_assignment_history (tenant_id, assignment_id, qr_code_id, qr_id, destination_url, released_by)
  select q.tenant_id, q.assignment_id, q.id, q.qr_id, x.destination_url, 'manual'
    from public.qr_codes q join public.qr_assignments x on x.id = q.assignment_id
   where q.tenant_id = p_tenant and ((p_assignment is not null and q.assignment_id = p_assignment) or (p_ids is not null and q.id = any(p_ids)));
  update public.qr_codes set assignment_id = null
   where tenant_id = p_tenant and assignment_id is not null
     and ((p_assignment is not null and assignment_id = p_assignment) or (p_ids is not null and id = any(p_ids)));
  get diagnostics n = row_count;
  update public.qr_assignments x set status = 'released', finished_at = now()
   where x.tenant_id = p_tenant and x.status in ('scheduled', 'active')
     and (x.id = p_assignment or not exists (select 1 from public.qr_codes q where q.assignment_id = x.id));
  return n;
end $$;

-- every 5 minutes: scheduled → active at the start; ended at the end (its QRs free, history kept)
create or replace function private.qr_release_due() returns int
language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  update public.qr_assignments set status = 'active' where status = 'scheduled' and starts_at <= now() and (ends_at is null or ends_at > now());
  insert into public.qr_assignment_history (tenant_id, assignment_id, qr_code_id, qr_id, destination_url, released_by, released_at)
  select q.tenant_id, x.id, q.id, q.qr_id, x.destination_url, 'auto-expiry', x.ends_at
    from public.qr_assignments x join public.qr_codes q on q.assignment_id = x.id
   where x.status in ('scheduled', 'active') and x.ends_at <= now();
  update public.qr_codes q set assignment_id = null
    from public.qr_assignments x
   where q.assignment_id = x.id and x.status in ('scheduled', 'active') and x.ends_at <= now();
  update public.qr_assignments set status = 'ended', finished_at = now() where status in ('scheduled', 'active') and ends_at <= now();
  get diagnostics n = row_count;
  return n;
end $$;

-- PUBLIC: a scan of <app>/q/<qr_id> → where to go (and the page settings); logs the scan
create or replace function public.qr_open(p_tenant uuid, p_qr text, p_agent text default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare q public.qr_codes; x public.qr_assignments; s public.qr_settings; v_state text; v_url text;
begin
  select * into s from public.qr_settings where tenant_id = p_tenant;
  select * into q from public.qr_codes where tenant_id = p_tenant and qr_id = upper(btrim(p_qr)) and archived_at is null;
  if q.id is null then
    v_state := 'unknown';
  elsif q.qr_type = 'permanent' then
    v_state := case when q.destination_url is null or (q.ends_at is not null and q.ends_at <= now()) then 'inactive' else 'go' end;
    v_url := q.destination_url;
  else
    if q.assignment_id is not null then select * into x from public.qr_assignments where id = q.assignment_id; end if;
    if x.id is null or (x.ends_at is not null and x.ends_at <= now()) or x.status in ('ended', 'released') then v_state := 'inactive';
    elsif x.starts_at > now() then v_state := 'not_yet';
    else v_state := 'go'; v_url := x.destination_url;
    end if;
  end if;
  insert into public.qr_scans (tenant_id, qr_code_id, qr_id, assignment_id, was_active, destination_at_scan, user_agent)
  values (p_tenant, q.id, left(upper(btrim(coalesce(p_qr, ''))), 40), x.id, v_state = 'go', case when v_state = 'go' then v_url end, left(p_agent, 300));
  if q.id is not null then update public.qr_codes set scan_count = scan_count + 1, last_scanned_at = now() where id = q.id; end if;
  return jsonb_build_object(
    'state', v_state, 'url', case when v_state = 'go' then v_url end, 'starts_at', case when v_state = 'not_yet' then x.starts_at end,
    'brand', coalesce(s.brand_name, 'Pride Computer Education'), 'color', coalesce(s.primary_color, '#1E4FD8'), 'logo', s.logo_url,
    'fallback', s.fallback_url, 'contact', coalesce(s.contact_text, 'Please contact the organiser.'), 'timezone', coalesce(s.timezone, 'Asia/Kolkata'));
end $$;
revoke all on function public.qr_open(uuid, text, text) from public;
grant execute on function public.qr_open(uuid, text, text) to anon, authenticated;

-- scans per day (last N days) and per QR / source / assignment, for the Scans tab
create or replace function public.qr_scan_stats(p_tenant uuid, p_days int) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when not private.has_permission(p_tenant, 'qr_codes', 'view') then null else jsonb_build_object(
    'total', (select count(*) from public.qr_scans where tenant_id = p_tenant and scanned_at >= now() - make_interval(days => p_days)),
    'active', (select count(*) from public.qr_scans where tenant_id = p_tenant and was_active and scanned_at >= now() - make_interval(days => p_days)),
    'by_day', coalesce((select jsonb_agg(jsonb_build_object('day', d, 'n', n) order by d) from (
        select (scanned_at at time zone 'Asia/Kolkata')::date d, count(*) n from public.qr_scans
         where tenant_id = p_tenant and scanned_at >= now() - make_interval(days => p_days) group by 1) z), '[]'::jsonb),
    'by_qr', coalesce((select jsonb_agg(jsonb_build_object('qr_id', qr_id, 'n', n) order by n desc) from (
        select qr_id, count(*) n from public.qr_scans where tenant_id = p_tenant and scanned_at >= now() - make_interval(days => p_days)
         group by 1 order by 2 desc limit 50) z), '[]'::jsonb),
    'by_source', coalesce((select jsonb_agg(jsonb_build_object('source', src, 'n', n) order by n desc) from (
        select coalesce(q.source, '(no source)') src, count(*) n from public.qr_scans s left join public.qr_codes q on q.id = s.qr_code_id
         where s.tenant_id = p_tenant and s.scanned_at >= now() - make_interval(days => p_days) group by 1 order by 2 desc limit 50) z), '[]'::jsonb),
    'by_assignment', coalesce((select jsonb_agg(jsonb_build_object('name', nm, 'n', n) order by n desc) from (
        select coalesce(x.name, x.destination_url) nm, count(*) n from public.qr_scans s join public.qr_assignments x on x.id = s.assignment_id
         where s.tenant_id = p_tenant and s.scanned_at >= now() - make_interval(days => p_days) group by 1 order by 2 desc limit 50) z), '[]'::jsonb)
  ) end
$$;

grant execute on function public.qr_settings_get(uuid), public.qr_settings_save(uuid, jsonb), public.qr_generate(uuid, int, text, text, text, text[], text),
  public.qr_update(uuid, jsonb), public.qr_archive(uuid, uuid[]), public.qr_assign(uuid, uuid[], text, timestamptz, timestamptz, text, boolean),
  public.qr_assignment_update(uuid, jsonb), public.qr_release(uuid, uuid, uuid[]), public.qr_scan_stats(uuid, int) to authenticated;
revoke execute on function public.qr_settings_get(uuid), public.qr_settings_save(uuid, jsonb), public.qr_generate(uuid, int, text, text, text, text[], text),
  public.qr_update(uuid, jsonb), public.qr_archive(uuid, uuid[]), public.qr_assign(uuid, uuid[], text, timestamptz, timestamptz, text, boolean),
  public.qr_assignment_update(uuid, jsonb), public.qr_release(uuid, uuid, uuid[]), public.qr_scan_stats(uuid, int) from anon;

select cron.unschedule('qr-release-due') where exists (select 1 from cron.job where jobname = 'qr-release-due');
select cron.schedule('qr-release-due', '*/5 * * * *', $c$ select private.qr_release_due() where exists (select 1 from public.qr_assignments where status in ('scheduled', 'active')); $c$);

-- Pride: the QR codes page is turned on
update public.tenants set extra_pages = array_append(coalesce(extra_pages, '{}'), '/qr-codes')
 where id = 'cfdf9009-0f78-4041-83c1-1975ce98e234' and not ('/qr-codes' = any(coalesce(extra_pages, '{}')));
