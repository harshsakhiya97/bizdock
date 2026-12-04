-- Attendance: a minimum shift from each person's own check-in (Amiett: 9 h), longer by late_extra_min when they
-- check in after the "Late after" time (Amiett: +30 min after 9:15). No shift_hours = off (other workspaces).
alter table public.attendance_settings add column if not exists shift_hours numeric(4,2);
alter table public.attendance_settings add column if not exists late_extra_min int not null default 0;
update public.attendance_settings set shift_hours = 9, late_extra_min = 30 where tenant_id = 'a9bcb05d-64c1-4037-8812-e659303ae35e';
