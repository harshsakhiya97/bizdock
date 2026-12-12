-- Webinar audience (students of courses): register 50 people a minute on Zoom instead of 25 (Shyam, 12 Dec).
-- Zoom's own limits are per second and far above this; each student is registered once.
do $$
declare d text;
begin
  select pg_get_functiondef('private.webinar_audience_tick()'::regprocedure) into d;
  if (length(d) - length(replace(d, 'limit 25', ''))) / length('limit 25') <> 1 then raise exception 'webinar_audience_tick: expected one "limit 25"'; end if;
  execute replace(d, 'limit 25', 'limit 50');
end $$;
