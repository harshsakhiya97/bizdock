-- Free meeting slots of one team member: the next p_days working days (from today), p_minutes each,
-- inside working hours (Mon–Fri 10:00–19:00, Sat 10:00–14:00, Sun off, India time), at least an hour from now,
-- not overlapping their scheduled meetings or booked calls (private.member_busy). Used by the public slots API.
create or replace function public.member_free_slots(p_member uuid, p_days int default 3, p_minutes int default 60)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to ''
as $function$
declare
  v_tenant uuid; v_name text; v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_len interval := make_interval(mins => greatest(15, least(240, p_minutes)));
  v_earliest timestamptz := now() + interval '1 hour';
  d date := v_today; n int := 0; v_days jsonb := '[]'::jsonb; v_slots jsonb; st time; en time; s timestamptz;
begin
  select m.tenant_id, coalesce(nullif(trim(coalesce(p.full_name, '')), ''), p.email) into v_tenant, v_name
    from public.tenant_members m left join public.profiles p on p.id = m.user_id
   where m.id = p_member and m.status = 'active';
  if v_tenant is null then return jsonb_build_object('error', 'Team member not found'); end if;
  while n < greatest(1, least(14, p_days)) and d < v_today + 30 loop
    -- working hours of the day
    st := case when extract(isodow from d) between 1 and 6 then time '10:00' end;
    en := case when extract(isodow from d) between 1 and 5 then time '19:00' when extract(isodow from d) = 6 then time '14:00' end;
    if st is not null then
      v_slots := '[]'::jsonb;
      s := (d + st) at time zone 'Asia/Kolkata';
      while s + v_len <= (d + en) at time zone 'Asia/Kolkata' loop
        if s >= v_earliest and not private.member_busy(v_tenant, p_member, s, s + v_len) then
          v_slots := v_slots || jsonb_build_object(
            'start', to_char(s at time zone 'Asia/Kolkata', 'HH24:MI'),
            'end', to_char((s + v_len) at time zone 'Asia/Kolkata', 'HH24:MI'),
            'label', trim(to_char(s at time zone 'Asia/Kolkata', 'FMHH12:MI am')) || ' – ' || trim(to_char((s + v_len) at time zone 'Asia/Kolkata', 'FMHH12:MI am')),
            'starts_at', s, 'ends_at', s + v_len);
        end if;
        s := s + v_len;
      end loop;
      -- today with nothing left (late in the day) doesn't count as one of the days
      if not (d = v_today and jsonb_array_length(v_slots) = 0) then
        v_days := v_days || jsonb_build_object('date', d, 'day', trim(to_char(d, 'Day')), 'slots', v_slots);
        n := n + 1;
      end if;
    end if;
    d := d + 1;
  end loop;
  return jsonb_build_object('member', v_name, 'timezone', 'Asia/Kolkata', 'minutes', extract(epoch from v_len)::int / 60, 'days', v_days);
end $function$;
revoke all on function public.member_free_slots(uuid, int, int) from public, anon, authenticated;
