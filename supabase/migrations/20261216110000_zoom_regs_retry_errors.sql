-- Registrations of meetings already held (last 30 days): pulled once, and pulled again every 30 minutes while the
-- last pull failed (e.g. the Zoom app lacked the registrants scope, added later).
do $do$
declare def text := pg_get_functiondef('public.meeting_regs_due(integer)'::regprocedure);
begin
  if position('interval ''30 minutes''' in def) > 0 then return; end if;
  def := replace(def, $a$or (m.meeting_date >= current_date - 30 and p.pulled_at is null))$a$,
                      $b$or (m.meeting_date >= current_date - 30 and (p.pulled_at is null or (p.error is not null and p.pulled_at < now() - interval '30 minutes'))))$b$);
  if position('interval ''30 minutes''' in def) = 0 then raise exception 'meeting_regs_due: anchor not found'; end if;
  execute def;
end
$do$;
