-- Calendar → leave requests (Parikshit): members ask for leave from the calendar (the same hr_leaves request HR approves).
-- Who sees a leave: the person, their Team Lead (members of the teams they lead), HR (Approve / reject leave),
-- Owner and Support (level 0 / 1, platform owner).

-- can I see this member's leave?
create or replace function private.leave_visible(t uuid, p_member uuid)
returns boolean language sql stable security definer set search_path to '' as $$
  select p_member = private.my_member_id(t)
      or private.is_platform_owner()
      or coalesce(private.my_level(t), 99) <= 1
      or private.has_permission(t, 'hr', 'leaves')
      or exists (select 1 from public.tenant_members me where me.tenant_id = t and me.user_id = (select auth.uid()) and me.status = 'active' and me.is_support)
      -- Team Lead: a member of a team I lead (by the team's list or its role)
      or exists (
        select 1 from public.work_teams wt
         where wt.tenant_id = t
           and (exists (select 1 from public.work_team_members l where l.team_id = wt.id and l.member_id = private.my_member_id(t) and l.is_lead and l.retired_at is null)
                or exists (select 1 from public.tenant_members me where me.id = private.my_member_id(t) and me.is_team_lead and wt.role_id is not null and me.role_id = wt.role_id))
           and (exists (select 1 from public.work_team_members x where x.team_id = wt.id and x.member_id = p_member and x.retired_at is null)
                or exists (select 1 from public.tenant_members x where x.id = p_member and x.tenant_id = t and wt.role_id is not null and x.role_id = wt.role_id)))
$$;

-- the HR Leave requests page follows the same rule (Team Leads now see their team's requests too)
drop policy if exists "hr_leaves: read visible" on public.hr_leaves;
create policy "hr_leaves: read visible" on public.hr_leaves for select to authenticated using (private.leave_visible(tenant_id, member_id));

-- the calendar's leaves: waiting and approved ones in a date range, with the person's name
create or replace function public.calendar_leaves(p_tenant uuid, p_from date, p_to date)
returns table (id uuid, member_id uuid, member_name text, from_date date, to_date date, kind text, start_time time, end_time time, reason text, status text, comment text, created_at timestamptz)
language sql stable security definer set search_path to '' as $$
  select l.id, l.member_id,
         coalesce(nullif(trim(coalesce(p.full_name, '')), ''), p.email, 'Someone'),
         l.from_date, l.to_date, l.kind, l.start_time, l.end_time, l.reason, l.status, l.comment, l.created_at
    from public.hr_leaves l
    left join public.tenant_members m on m.id = l.member_id
    left join public.profiles p on p.id = m.user_id
   where l.tenant_id = p_tenant and l.status in ('requested', 'approved')
     and l.from_date <= p_to and l.to_date >= p_from
     and private.leave_visible(p_tenant, l.member_id)
   order by l.from_date
$$;
grant execute on function public.calendar_leaves(uuid, date, date) to authenticated;

-- change my own request while HR hasn't decided it
create or replace function public.hr_leave_edit(p_id uuid, p_from date, p_to date, p_kind text, p_start time, p_end time, p_reason text)
returns void language plpgsql security definer set search_path to '' as $$
declare l public.hr_leaves;
begin
  select * into l from public.hr_leaves where id = p_id;
  if l.id is null then raise exception 'Leave request not found.'; end if;
  if l.member_id is distinct from private.my_member_id(l.tenant_id) then raise exception 'You can change only your own request.'; end if;
  if l.status <> 'requested' then raise exception 'HR has already decided this request; it can’t be changed.'; end if;
  if p_from is null or p_to is null or p_to < p_from then raise exception 'Pick the leave dates (the end can’t be before the start).'; end if;
  if p_kind = 'half' and p_to <> p_from then raise exception 'A half-day leave is one day.'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'Write the reason.'; end if;
  if exists (select 1 from public.hr_leaves x where x.member_id = l.member_id and x.id <> l.id and x.status in ('requested', 'approved') and x.from_date <= p_to and x.to_date >= p_from) then
    raise exception 'You already have a leave request on these dates.';
  end if;
  update public.hr_leaves
     set from_date = p_from, to_date = p_to, kind = coalesce(nullif(p_kind, ''), 'full'),
         start_time = case when p_kind = 'half' then p_start end, end_time = case when p_kind = 'half' then p_end end, reason = trim(p_reason)
   where id = p_id;
end $$;
grant execute on function public.hr_leave_edit(uuid, date, date, text, time, time, text) to authenticated;
