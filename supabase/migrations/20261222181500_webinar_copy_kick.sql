-- "Who joins each date?" = Day 1's people (+ new registrations): the copy to the later dates starts the moment someone
-- registers, not at the next minute. At most one start every 10 s (a list of 50 registered together starts it once);
-- the every-minute job still picks up anything left over.

create table if not exists private.webinar_copy_kick (id int primary key default 1 check (id = 1), at timestamptz not null default '-infinity');
insert into private.webinar_copy_kick (id) values (1) on conflict do nothing;

create or replace function private.webinar_regs_copy_kick()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
begin
  if exists (select 1 from new_rows n join public.webinars w on w.id = n.webinar_id
              where w.reg_mode in ('day1', 'carry') and n.join_url is not null) then
    update private.webinar_copy_kick set at = now() where id = 1 and at < now() - interval '10 seconds';
    if found then
      begin
        perform private.kick_zoom('{"action":"day1_copy"}'::jsonb);
      exception when others then null;
      end;
    end if;
  end if;
  return null;
end $$;

drop trigger if exists webinar_registrations_copy_kick on public.webinar_registrations;
create trigger webinar_registrations_copy_kick
  after insert on public.webinar_registrations
  referencing new table as new_rows
  for each statement execute function private.webinar_regs_copy_kick();
