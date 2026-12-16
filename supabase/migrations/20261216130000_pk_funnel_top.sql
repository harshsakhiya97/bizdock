-- Dashboard (New CEO): the top of the two funnels: webinar registrants and how many bought the first paid step.
create or replace function public.pk_funnel_top(p_tenant uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare res jsonb;
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  with st as (
    select distinct x.lead_id, private.pk_step(x.product, x.paid) step from private.pk_buys(p_tenant) x
  ), w as (
    select l.id,
           l.tags && array['Coach Webinar 2025', 'Coach Webinar 2026'] coach,
           'OSP Webinar 2026' = any (l.tags) osp
      from public.leads l
     where l.tenant_id = p_tenant and not l.is_archived
       and l.tags && array['Coach Webinar 2025', 'Coach Webinar 2026', 'OSP Webinar 2026']
  )
  select jsonb_build_object(
    'coach', jsonb_build_object('people', count(*) filter (where w.coach),
                                'yes', count(*) filter (where w.coach and exists (select 1 from st where st.lead_id = w.id and st.step = 'bootcamp'))),
    'osp', jsonb_build_object('people', count(*) filter (where w.osp),
                              'yes', count(*) filter (where w.osp and exists (select 1 from st where st.lead_id = w.id and st.step = 'vip'))))
    into res from w;
  return res;
end $$;
grant execute on function public.pk_funnel_top(uuid) to authenticated;
