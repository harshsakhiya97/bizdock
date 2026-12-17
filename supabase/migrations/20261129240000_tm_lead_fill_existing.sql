-- TagMango sync: when the phone/email already belongs to a CRM lead (added by hand first),
-- fill what that lead is missing: TagMango user id, email, the TagMango tag. Never overwrites.
do $m$
declare d text;
begin
  select pg_get_functiondef(p.oid) into d from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='private' and p.proname='tm_lead';
  if position('fill what the CRM lead is missing' in d) = 0 then
    d := replace(d,
      $a$  if lead_id is not null then
    if p_at is not null then$a$,
      $a$  if lead_id is not null then
    -- fill what the CRM lead is missing (lead added by hand before the TagMango sign-up); never overwrite
    update public.leads l
       set extra = case when coalesce(l.extra->>'tagmango_id', '') = '' and nullif(p_c->>'_id', '') is not null
                        then coalesce(l.extra, '{}'::jsonb) || jsonb_build_object('tagmango_id', p_c->>'_id') else l.extra end,
           email = coalesce(l.email, v_email),
           tags = case when 'TagMango' = any (coalesce(l.tags, '{}')) then l.tags else array_append(coalesce(l.tags, '{}'), 'TagMango') end
     where l.id = lead_id
       and (coalesce(l.extra->>'tagmango_id', '') = '' or (l.email is null and v_email is not null) or not ('TagMango' = any (coalesce(l.tags, '{}'))));
    if p_at is not null then$a$);
    if position('fill what the CRM lead is missing' in d) = 0 then raise exception 'anchor not found'; end if;
    execute d;
  end if;
end $m$;
