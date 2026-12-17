-- Team leads rate scorecards and Admin / HR approve requests and edit teams/KRAs; these roles are decided by team
-- membership (work_team_members), which the app checks. Members of the workspace may write; other workspaces can't.
create policy "scorecards: member write" on public.scorecards for all using (private.is_member(tenant_id)) with check (private.is_member(tenant_id));
create policy "scorecard_items: member write" on public.scorecard_items for all using (private.is_member(tenant_id)) with check (private.is_member(tenant_id));
create policy "approval_requests: member decide" on public.approval_requests for update using (private.is_member(tenant_id)) with check (private.is_member(tenant_id));
create policy "work_teams: member write" on public.work_teams for all using (private.is_member(tenant_id)) with check (private.is_member(tenant_id));
create policy "work_team_members: member write" on public.work_team_members for all using (private.is_member(tenant_id)) with check (private.is_member(tenant_id));
create policy "kra_sets: member write" on public.kra_sets for all using (private.is_member(tenant_id)) with check (private.is_member(tenant_id));
create policy "kras: member write" on public.kras for all using (private.is_member(tenant_id)) with check (private.is_member(tenant_id));
