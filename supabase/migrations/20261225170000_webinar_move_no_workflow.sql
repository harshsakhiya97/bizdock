-- Moving a lead to a webinar session no longer needs the webinar's registration workflow switched on:
-- without it the lead is still put on that session (no Zoom registration / joining link, no workflow messages).
do $$
declare
  sig text := 'public.webinar_move_lead(uuid,uuid)';
  def text;
begin
  def := pg_get_functiondef(sig::regprocedure);
  if position('no registration workflow: the lead is still put on the session' in def) > 0 then return; end if;
  def := replace(def,
    E'  if wf is null then\n    raise exception ''Switch on the registration workflow of “%” first: it registers the lead on Zoom and sends the joining link.'', w.title;\n  end if;\n',
    '');
  def := replace(def,
    E'  insert into public.workflow_runs (tenant_id, workflow_id, lead_id, event_id)\n  values (ev.tenant_id, wf, p_lead, ev.id)\n  on conflict (workflow_id, lead_id, event_id) where event_id is not null and not is_test\n  do update set status = ''queued'', node_id = ''trigger'', next_at = now(), log = ''[]''::jsonb, error = null, state = ''{}''::jsonb, updated_at = now();\n  begin perform private.kick_workflow_runner(); exception when others then null; end;\n',
    E'  if wf is null then\n    -- no registration workflow: the lead is still put on the session (no Zoom link, no messages)\n    insert into public.webinar_registrations (tenant_id, webinar_id, event_id, lead_id)\n    select ev.tenant_id, w.id, ev.id, p_lead\n     where not exists (select 1 from public.webinar_registrations where event_id = ev.id and lead_id = p_lead);\n  else\n  insert into public.workflow_runs (tenant_id, workflow_id, lead_id, event_id)\n  values (ev.tenant_id, wf, p_lead, ev.id)\n  on conflict (workflow_id, lead_id, event_id) where event_id is not null and not is_test\n  do update set status = ''queued'', node_id = ''trigger'', next_at = now(), log = ''[]''::jsonb, error = null, state = ''{}''::jsonb, updated_at = now();\n  begin perform private.kick_workflow_runner(); exception when others then null; end;\n  end if;\n');
  if position('Switch on the registration workflow' in def) > 0 or position('no registration workflow: the lead is still put on the session' in def) = 0 then
    raise exception 'webinar_move_lead: text not found';
  end if;
  execute def;
end $$;

-- it tells the app whether the registration workflow ran (false: put on the session without Zoom / messages)
do $$
declare
  sig text := 'public.webinar_move_lead(uuid,uuid)';
  def text;
begin
  def := pg_get_functiondef(sig::regprocedure);
  if position('''workflow'', wf is not null' in def) > 0 then return; end if;
  def := replace(def, 'return jsonb_build_object(''moved_from'', moved,', 'return jsonb_build_object(''workflow'', wf is not null, ''moved_from'', moved,');
  if position('''workflow'', wf is not null' in def) = 0 then raise exception 'webinar_move_lead: text not found'; end if;
  execute def;
end $$;
