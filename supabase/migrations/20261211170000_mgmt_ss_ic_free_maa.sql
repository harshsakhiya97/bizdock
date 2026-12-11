-- mgmt_ss_ic: also how many of the free (Inner Circle) people have the Academy (MAA), so the batch's Academy split stays right when they are counted as participants
create or replace function public.mgmt_ss_ic(p_tenant uuid)
returns jsonb language plpgsql stable security definer set search_path to '' set statement_timeout to '60s' as $$
declare r jsonb;
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  with si as (select * from private.mgmt_ss_ic(p_tenant)),
  w as (select * from private.mgmt_batch_windows(p_tenant, 'ss')),
  ma as (select lead_id, min(joined) joined from private.mgmt_maa_members(p_tenant) group by lead_id)
  select coalesce(jsonb_agg(jsonb_build_object('batch', batch, 'ic', n, 'free', f, 'paid', p, 'linked', l, 'free_maa', fm) order by batch), '[]'::jsonb) into r
    from (select si.batch, count(*) n, count(*) filter (where not si.paid) f, count(*) filter (where si.paid) p, bool_or(si.linked) l,
                 count(*) filter (where not si.paid and ma.joined <= coalesce(w.close_d, current_date)) fm
            from si join w on w.batch = si.batch left join ma on ma.lead_id = si.lead_id group by si.batch) x;
  return r;
end $$;
