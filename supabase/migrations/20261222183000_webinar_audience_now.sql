-- On saving a webinar the app registers its participants straight away (zoom function, action audience_now). The
-- every-minute jobs (uploaded list / course students) leave a webinar alone for 3 minutes after it's saved, so the
-- two never register the same people at once; after that they pick up whatever is left, as before.
do $$
declare
  def text;
begin
  def := pg_get_functiondef('private.webinar_csv_tick()'::regprocedure);
  if position('where audience = ''csv'' and archived_at is null and coalesce(is_active, true) loop' in def) > 0 then
    execute replace(def,
      'where audience = ''csv'' and archived_at is null and coalesce(is_active, true) loop',
      'where audience = ''csv'' and archived_at is null and coalesce(is_active, true) and updated_at < now() - interval ''3 minutes'' loop');
  elsif position('updated_at < now() - interval ''3 minutes''' in def) = 0 then
    raise exception 'webinar_csv_tick: loop not found';
  end if;

  def := pg_get_functiondef('private.webinar_audience_tick()'::regprocedure);
  if position('where audience = ''courses'' and cardinality(audience_courses) > 0 and archived_at is null and coalesce(is_active, true) loop' in def) > 0 then
    execute replace(def,
      'where audience = ''courses'' and cardinality(audience_courses) > 0 and archived_at is null and coalesce(is_active, true) loop',
      'where audience = ''courses'' and cardinality(audience_courses) > 0 and archived_at is null and coalesce(is_active, true) and updated_at < now() - interval ''3 minutes'' loop');
  elsif position('updated_at < now() - interval ''3 minutes''' in def) = 0 then
    raise exception 'webinar_audience_tick: loop not found';
  end if;
end $$;
