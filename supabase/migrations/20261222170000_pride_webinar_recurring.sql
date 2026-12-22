-- Pride (22 Dec 2026): a weekly webinar is one Zoom recurring meeting, as in Parikshit Sir's workspace
-- (the 'webinar-recurring' flag; see 20261221170000_webinar_recurring_zoom.sql). Only adds the flag.
update public.tenants set extra_pages = array_append(coalesce(extra_pages, '{}'), 'webinar-recurring')
 where id = 'cfdf9009-0f78-4041-83c1-1975ce98e234' and not ('webinar-recurring' = any (coalesce(extra_pages, '{}')));
