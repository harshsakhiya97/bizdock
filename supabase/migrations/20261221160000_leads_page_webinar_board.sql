-- Leads → Webinars board (server lists): two more p_board values for leads_page_tagged, no new arguments
--   'no_webinar:<date>'  leads not on any (not moved, not called off) webinar session from that date on
--   'webinar:<event id>' leads registered (not moved) for that session
do $mig$
declare
  sig regprocedure := 'public.leads_page_tagged(uuid,text,text,uuid,uuid,text,date,date,uuid,text,integer,integer,uuid,uuid,boolean,uuid[],uuid[],text[],uuid[],text,integer,text[])'::regprocedure;
  def text := pg_get_functiondef(sig);
  old text := $o$or (p_board = 'leads' and b.temperature is distinct from 'not_interested' and b.next_follow_up_at is null))$o$;
  new text := $n$or (p_board = 'leads' and b.temperature is distinct from 'not_interested' and b.next_follow_up_at is null)
            or (p_board like 'no_webinar:%' and not exists (
                  select 1 from public.webinar_registrations wr join public.events we on we.id = wr.event_id
                   where wr.lead_id = b.id and wr.moved_to_event is null and not we.is_cancelled
                     and we.event_date >= substr(p_board, 12)::date))
            or (p_board like 'webinar:%' and exists (
                  select 1 from public.webinar_registrations wr
                   where wr.lead_id = b.id and wr.event_id = substr(p_board, 9)::uuid and wr.moved_to_event is null)))$n$;
begin
  if position('no_webinar:' in def) > 0 then return; end if;
  if position(old in def) = 0 then raise exception 'leads_page_tagged changed: its board filter was not found'; end if;
  execute replace(def, old, new);
end $mig$;
