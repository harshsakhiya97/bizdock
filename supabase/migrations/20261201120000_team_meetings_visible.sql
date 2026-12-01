-- My Calendar → All team members: team (internal) meetings are seen by whoever may see others' calendars
-- (Meetings → view; owner / system roles), not only by their members and who added them — as the calendar already offers
drop policy if exists "meetings: read" on public.meetings;
create policy "meetings: read" on public.meetings for select using (
  private.is_member(tenant_id) and (
    private.my_member_id(tenant_id) = any (members)
    or created_by = private.my_member_id(tenant_id)
    or (kind = 'team' and private.has_permission(tenant_id, 'meetings', 'view'))
    or (kind = 'lead' and private.has_permission(tenant_id, 'meetings', 'view') and private.can_access_sub(business_id, sub_business_id)
        and exists (select 1 from public.leads l where l.id = meetings.lead_id and private.can_see_lead(l.tenant_id, l.business_id, l.owner_id)))
  )
);
