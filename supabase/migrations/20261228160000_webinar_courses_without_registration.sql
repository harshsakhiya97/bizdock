-- A webinar with "Need registration?" off can be for the students of some courses (audience 'courses'):
-- nobody is registered on Zoom (no join links of their own, no attendance), and the students get the webinar's
-- bulk WhatsApp reminders with its plain link. Webinars with registration on work as before. No data is changed.
do $$
declare d text; n text;
begin
  -- course students are registered on Zoom only when the webinar needs registration
  d := pg_get_functiondef('private.webinar_audience_tick'::regproc);
  n := replace(d, 'where audience = ''courses'' and cardinality(audience_courses) > 0 and archived_at is null',
                  'where audience = ''courses'' and cardinality(audience_courses) > 0 and coalesce(needs_registration, true) and archived_at is null');
  if n = d then raise exception 'webinar_audience_tick: courses loop not found'; end if;
  execute n;

  -- bulk reminders: also the students of the courses of a webinar without registration
  d := pg_get_functiondef('private.webinar_bulk_tick'::regproc);
  n := replace(d, 'and (l.id is null or not l.is_archived)
                ) x',
'and (l.id is null or not l.is_archived)
                  union all
                  select l.id, coalesce(nullif(trim(concat_ws('' '', l.first_name, l.last_name)), ''''), ''there''),
                         coalesce(nullif(l.whatsapp, ''''), l.phone), 3
                    from public.webinars wb
                    join public.purchases pu on pu.tenant_id = wb.tenant_id and pu.status = ''active'' and pu.product_id = any (wb.audience_courses)
                    join public.leads l on l.id = pu.lead_id
                   where wb.id = w.webinar_id and wb.audience = ''courses'' and not coalesce(wb.needs_registration, true)
                     and not l.is_archived
                     and not exists (select 1 from public.purchases x where x.tenant_id = wb.tenant_id and x.lead_id = l.id and x.status = ''active''
                                      and x.product_id = any (coalesce(wb.audience_exclude_courses, ''{}'')))
                ) x');
  if n = d then raise exception 'webinar_bulk_tick: recipients list not found'; end if;
  execute n;
end $$;
