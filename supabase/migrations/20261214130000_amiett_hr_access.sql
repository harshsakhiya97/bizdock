-- Amiett: HR & Payroll access for the Administration / HR team (data only, safe to re-run).
-- The app reads hr.* permissions: holidays_view, holidays, leaves_view, leaves, summary,
-- attendance_report, salary, staff, settings.
update public.roles
   set permissions = coalesce(permissions, '{}'::jsonb)
     || jsonb_build_object('hr', coalesce(permissions->'hr', '{}'::jsonb) || jsonb_build_object(
          'holidays_view', true, 'holidays', true,
          'leaves_view', true, 'leaves', true,
          'summary', true, 'attendance_report', true,
          'salary', true, 'staff', true, 'settings', true))
 where id = '18facb16-3783-424a-a4cd-15afe8b61507';
