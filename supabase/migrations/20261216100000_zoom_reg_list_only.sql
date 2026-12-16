-- Meetings with "Needs registration": the zoom-registrants pull (every 5 min) also runs for workspaces with
-- 'zoom-reg-list' in tenants.extra_pages (Pride): registrations are only listed (meeting → Registrations tab),
-- no lead is matched, made or noted. 'zoom-reg-leads' (Amiett) keeps adding them as leads, as before.
-- Meetings from the last 30 days not pulled yet are pulled once too (registrations of meetings already held).
do $do$
declare def text;
begin
  def := pg_get_functiondef('public.meeting_regs_due(integer)'::regprocedure);
  if position('zoom-reg-list' in def) = 0 then
    def := replace(def, $a$and 'zoom-reg-leads' = any(coalesce(t.extra_pages, '{}'))$a$,
                        $b$and coalesce(t.extra_pages, '{}') && array['zoom-reg-leads', 'zoom-reg-list']$b$);
    def := replace(def, $a$     and m.meeting_date between current_date - 1 and current_date + 60
     and (p.pulled_at is null or p.pulled_at < now() - interval '5 minutes')$a$,
                        $b$     and ((m.meeting_date between current_date - 1 and current_date + 60
           and (p.pulled_at is null or p.pulled_at < now() - interval '5 minutes'))
          or (m.meeting_date >= current_date - 30 and p.pulled_at is null))$b$);
    if position('zoom-reg-list' in def) = 0 or position('current_date - 30' in def) = 0 then raise exception 'meeting_regs_due: anchor not found'; end if;
    execute def;
  end if;

  def := pg_get_functiondef('public.meeting_regs_save(uuid, jsonb, text)'::regprocedure);
  if position('zoom-reg-leads' in def) = 0 then
    -- list-only workspaces: skip the lead matching / making / note (lid stays null)
    def := replace(def, $a$    lid := null;
    if ph is not null and length(private.norm_phone(ph)) >= 10 then$a$,
                        $b$    lid := null;
    if not exists (select 1 from public.tenants t where t.id = m.tenant_id and 'zoom-reg-leads' = any(coalesce(t.extra_pages, '{}'))) then
      null;
    elsif ph is not null and length(private.norm_phone(ph)) >= 10 then$b$);
    def := replace(def, $a$    if lid is null and em is not null then
      select l.id into lid$a$, $b$    if lid is null and em is not null and exists (select 1 from public.tenants t where t.id = m.tenant_id and 'zoom-reg-leads' = any(coalesce(t.extra_pages, '{}'))) then
      select l.id into lid$b$);
    def := replace(def, $a$    if lid is null and ph is not null and length(private.norm_phone(ph)) >= 10 and biz is not null then$a$,
                        $b$    if lid is null and ph is not null and length(private.norm_phone(ph)) >= 10 and biz is not null
       and exists (select 1 from public.tenants t where t.id = m.tenant_id and 'zoom-reg-leads' = any(coalesce(t.extra_pages, '{}'))) then$b$);
    if (length(def) - length(replace(def, 'zoom-reg-leads', ''))) / length('zoom-reg-leads') <> 3 then raise exception 'meeting_regs_save: anchors not found'; end if;
    execute def;
  end if;
end
$do$;

-- Pride: list registrations
update public.tenants set extra_pages = array_append(coalesce(extra_pages, '{}'), 'zoom-reg-list')
 where id = 'cfdf9009-0f78-4041-83c1-1975ce98e234' and not ('zoom-reg-list' = any(coalesce(extra_pages, '{}')));
