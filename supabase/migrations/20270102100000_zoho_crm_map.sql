-- Zoho CRM step 2: the copied Zoho records (zoho_records) into BizDock.
--   Users            → team members, matched by email (no logins are made)
--   Products         → products (Masters)
--   Leads, Contacts  → leads (matched by phone / email: BizDock's data stays, Zoho fills only empty fields)
--   Deals (won)      → purchases (the lead becomes a customer); other deals: their stage kept on the lead
--   Invoices         → invoices
--   Calls, Tasks     → follow-ups (done / pending; a pending one only when the lead has no next follow-up yet)
--   Notes            → notes on the lead
-- Other modules stay in the copy only. The business the records go to: the connection's business (config.business_id).

-- lead-added workflows don't start for imported Zoho leads (no welcome messages to old contacts)
create or replace function private.start_lead_added_workflows()
 returns trigger language plpgsql security definer set search_path to ''
as $function$
declare v_count int;
begin
  if coalesce(current_setting('bizdock.no_workflows', true), '') = 'on' then return null; end if;
  begin
    insert into public.workflow_runs (tenant_id, workflow_id, lead_id)
    select new.tenant_id, w.id, new.id
      from public.workflows w
      cross join lateral (select n.value -> 'data' as d from jsonb_array_elements(w.nodes) n where n.value ->> 'id' = 'trigger' limit 1) t
     where w.tenant_id = new.tenant_id and w.is_active and w.archived_at is null
       and w.trigger_type = 'lead_added'
       and (w.funnel_id is null or w.funnel_id = new.funnel_id)
       and case coalesce(t.d ->> 'source', 'any')
             when 'form' then new.webhook_id is not null or new.sheet_id is not null or new.landing_page_id is not null
             when 'manual' then new.created_by is not null and new.webhook_id is null and new.sheet_id is null
             when 'import' then new.created_by is null and new.webhook_id is null and new.sheet_id is null and new.landing_page_id is null
             else true end;
    get diagnostics v_count = row_count;
    if v_count > 0 then
      begin perform private.kick_workflow_runner(); exception when others then null; end;
    end if;
  exception when others then
    null; -- a workflow problem never stops a lead from being saved
  end;
  return null;
end $function$;

-- text of a Zoho value ('' / null → null)
create or replace function private.zt(v jsonb) returns text language sql immutable as $$
  select nullif(btrim(case when v is null or jsonb_typeof(v) = 'null' then null
                           when jsonb_typeof(v) = 'string' then v #>> '{}'
                           when jsonb_typeof(v) = 'object' then coalesce(v ->> 'name', v ->> 'id')
                           else v #>> '{}' end), '')
$$;
create or replace function private.zn(v jsonb) returns numeric language sql immutable as $$
  select case when private.zt(v) ~ '^-?[0-9]+(\.[0-9]+)?$' then private.zt(v)::numeric end
$$;

/** the BizDock record a Zoho id was mapped to (any module) */
create or replace function private.zoho_local(p_integration uuid, p_zoho_id text, p_table text)
returns uuid language sql stable security definer set search_path to '' as $$
  select r.local_id from public.zoho_records r
   where r.integration_id = p_integration and r.zoho_id = p_zoho_id and r.local_table = p_table and r.local_id is not null
   limit 1
$$;

/** a Zoho owner / user → team member (by the Users copy, else by email) */
create or replace function private.zoho_member(p_integration uuid, p_tenant uuid, p_owner jsonb)
returns uuid language sql stable security definer set search_path to '' as $$
  select coalesce(
    private.zoho_local(p_integration, p_owner ->> 'id', 'tenant_members'),
    (select m.id from public.tenant_members m join public.profiles p on p.id = m.user_id
      where m.tenant_id = p_tenant and m.removed_at is null and p_owner ->> 'email' is not null and lower(p.email) = lower(p_owner ->> 'email') limit 1))
$$;

/** the lead an activity belongs to: Who_Id (lead / contact), else What_Id (a deal → its contact) */
create or replace function private.zoho_lead_of(p_integration uuid, d jsonb)
returns uuid language plpgsql stable security definer set search_path to '' as $$
declare v uuid; deal jsonb;
begin
  v := private.zoho_local(p_integration, d #>> '{Who_Id,id}', 'leads');
  if v is not null then return v; end if;
  v := private.zoho_local(p_integration, d #>> '{What_Id,id}', 'leads');
  if v is not null then return v; end if;
  v := private.zoho_local(p_integration, d #>> '{Parent_Id,id}', 'leads');
  if v is not null then return v; end if;
  select r.data into deal from public.zoho_records r where r.integration_id = p_integration and r.module = 'Deals'
     and r.zoho_id = coalesce(d #>> '{What_Id,id}', d #>> '{Parent_Id,id}') limit 1;
  if deal is not null then
    return private.zoho_local(p_integration, deal #>> '{Contact_Name,id}', 'leads');
  end if;
  return null;
end $$;

/** one Zoho lead / contact → a BizDock lead (found by phone / email, else added) */
create or replace function private.zoho_map_person(r public.zoho_records, p_biz uuid)
returns uuid language plpgsql security definer set search_path to '' as $$
declare
  d jsonb := r.data;
  v_ph text := private.zt(coalesce(d -> 'Mobile', d -> 'Phone'));
  v_em text := lower(private.zt(coalesce(d -> 'Email', d -> 'Secondary_Email')));
  v_fname text := coalesce(private.zt(d -> 'First_Name'), private.zt(d -> 'Last_Name'), private.zt(d -> 'Full_Name'), 'Zoho contact');
  v_lname text := case when private.zt(d -> 'First_Name') is not null then private.zt(d -> 'Last_Name') end;
  v_city text := coalesce(private.zt(d -> 'City'), private.zt(d -> 'Mailing_City'));
  v_src uuid;
  v_owner uuid := private.zoho_member(r.integration_id, r.tenant_id, d -> 'Owner');
  v_temp text := case lower(coalesce(private.zt(d -> 'Rating'), '')) when 'hot' then 'hot' when 'warm' then 'warm' when 'cold' then 'cold' end;
  v_tags text[] := coalesce((select array_agg(tg.v ->> 'name') from jsonb_array_elements(case when jsonb_typeof(d -> 'Tag') = 'array' then d -> 'Tag' else '[]'::jsonb end) tg(v) where tg.v ->> 'name' is not null), '{}');
  v_z jsonb := jsonb_strip_nulls(jsonb_build_object('module', r.module, 'id', r.zoho_id, 'status', private.zt(coalesce(d -> 'Lead_Status', d -> 'Contact_Status')),
                                'source', private.zt(d -> 'Lead_Source'), 'created', private.zt(d -> 'Created_Time')));
  lid uuid := r.local_id;
begin
  if private.zt(d -> 'Lead_Source') is not null then
    select id into v_src from public.lead_sources where tenant_id = r.tenant_id and lower(name) = lower(private.zt(d -> 'Lead_Source')) limit 1;
    if v_src is null then
      insert into public.lead_sources (tenant_id, name) values (r.tenant_id, private.zt(d -> 'Lead_Source')) returning id into v_src;
    end if;
  end if;
  if lid is null and v_ph is not null and length(regexp_replace(v_ph, '\D', '', 'g')) >= 10 then
    select id into lid from public.leads where tenant_id = r.tenant_id and private.ph10(phone) = private.ph10(v_ph) order by created_at limit 1;
  end if;
  if lid is null and v_em is not null then
    select id into lid from public.leads where tenant_id = r.tenant_id and lower(email) = v_em order by created_at limit 1;
  end if;
  if lid is not null then
    -- BizDock's data stays; Zoho fills what's empty
    update public.leads l set
      last_name = coalesce(nullif(l.last_name, ''), v_lname),
      email = coalesce(nullif(l.email, ''), v_em),
      city = coalesce(nullif(l.city, ''), v_city),
      source_id = coalesce(l.source_id, v_src),
      owner_id = coalesce(l.owner_id, v_owner),
      temperature = case when coalesce(l.temperature, 'new') = 'new' and v_temp is not null then v_temp else l.temperature end,
      notes = coalesce(nullif(l.notes, ''), private.zt(d -> 'Description')),
      extra = coalesce(l.extra, '{}'::jsonb) || jsonb_build_object('zoho', coalesce(l.extra -> 'zoho', '{}'::jsonb) || v_z)
     where l.id = lid;
    if not found then lid := null; end if;
  end if;
  if lid is null then
    if v_ph is null then raise exception 'no phone number (and no BizDock lead with this email)'; end if;
    insert into public.leads (tenant_id, business_id, first_name, last_name, phone, email, city, source_id, owner_id, temperature, notes, tags, extra, created_at)
    values (r.tenant_id, p_biz, v_fname, v_lname, v_ph, v_em, v_city, v_src, v_owner, coalesce(v_temp, 'new'), private.zt(d -> 'Description'),
            array(select distinct x from unnest(v_tags || array['Zoho']) x), jsonb_build_object('zoho', v_z),
            coalesce(nullif(d ->> 'Created_Time', '')::timestamptz, now()))
    returning id into lid;
  end if;
  return lid;
end $$;

/** one copied record → BizDock; returns (table, id) */
create or replace function private.zoho_map_one(r public.zoho_records, p_biz uuid, out t text, out lid uuid)
language plpgsql security definer set search_path to '' as $$
declare
  d jsonb := r.data;
  lead uuid;
  who uuid;
  amt numeric;
  st text;
  pending boolean;
  due timestamptz;
begin
  case r.module
  when 'Users' then
    t := 'tenant_members';
    select m.id into lid from public.tenant_members m join public.profiles p on p.id = m.user_id
     where m.tenant_id = r.tenant_id and m.removed_at is null and lower(p.email) = lower(private.zt(d -> 'email')) limit 1;
    if lid is null then raise exception 'no team member with the email %', coalesce(private.zt(d -> 'email'), '—'); end if;

  when 'Products' then
    t := 'products';
    lid := r.local_id;
    if lid is null then
      select id into lid from public.products where tenant_id = r.tenant_id and (external_ref = 'zoho:' || r.zoho_id
        or (business_id = p_biz and lower(name) = lower(private.zt(d -> 'Product_Name')))) limit 1;
    end if;
    if lid is null then
      insert into public.products (tenant_id, business_id, name, code, description, price, is_active, kind, source, external_ref)
      values (r.tenant_id, p_biz, coalesce(private.zt(d -> 'Product_Name'), 'Zoho product'), private.zt(d -> 'Product_Code'), private.zt(d -> 'Description'),
              private.zn(d -> 'Unit_Price'), coalesce((d ->> 'Product_Active')::boolean, true), 'product', 'zoho', 'zoho:' || r.zoho_id)
      returning id into lid;
    else
      update public.products set price = coalesce(price, private.zn(d -> 'Unit_Price')), code = coalesce(code, private.zt(d -> 'Product_Code')),
             external_ref = coalesce(external_ref, 'zoho:' || r.zoho_id) where id = lid;
    end if;

  when 'Leads', 'Contacts' then
    t := 'leads';
    lid := private.zoho_map_person(r, p_biz);

  when 'Deals' then
    lead := private.zoho_local(r.integration_id, d #>> '{Contact_Name,id}', 'leads');
    if lead is null then raise exception 'the deal''s contact isn''t in BizDock'; end if;
    st := coalesce(private.zt(d -> 'Stage'), '');
    if st ~* 'won' or private.zn(d -> 'Probability') = 100 then
      t := 'purchases';
      amt := greatest(coalesce(private.zn(d -> 'Amount'), 0), 0);
      insert into public.purchases (tenant_id, business_id, lead_id, name, price, total_amount, paid_amount, purchase_date, status, notes, external_ref)
      values (r.tenant_id, (select business_id from public.leads where id = lead), lead, left(coalesce(private.zt(d -> 'Deal_Name'), 'Zoho deal'), 200),
              amt, amt, amt, coalesce(nullif(d ->> 'Closing_Date', '')::date, (d ->> 'Modified_Time')::date), 'active', private.zt(d -> 'Description'), 'zoho:deal:' || r.zoho_id)
      on conflict (tenant_id, external_ref) where external_ref is not null
      do update set name = excluded.name, price = excluded.price, total_amount = excluded.total_amount, paid_amount = excluded.paid_amount, purchase_date = excluded.purchase_date
      returning id into lid;
    else
      t := 'leads';
      lid := lead;
      update public.leads set extra = coalesce(extra, '{}'::jsonb) || jsonb_build_object('zoho_deal', jsonb_strip_nulls(jsonb_build_object('name', private.zt(d -> 'Deal_Name'), 'stage', st, 'amount', private.zn(d -> 'Amount'))))
       where id = lead;
    end if;

  when 'Invoices' then
    t := 'invoices';
    lead := private.zoho_local(r.integration_id, d #>> '{Contact_Name,id}', 'leads');
    amt := coalesce(private.zn(d -> 'Grand_Total'), 0);
    if r.local_id is not null and exists (select 1 from public.invoices where id = r.local_id) then
      update public.invoices set amount = coalesce(private.zn(d -> 'Sub_Total'), amt), gst_amount = coalesce(private.zn(d -> 'Tax'), 0), total_amount = amt,
             invoice_date = coalesce(nullif(d ->> 'Invoice_Date', '')::date, invoice_date), lead_id = coalesce(lead_id, lead)
       where id = r.local_id;
      lid := r.local_id;
    else
      insert into public.invoices (tenant_id, business_id, lead_id, client_name, phone, invoice_no, invoice_date, gst_applicable, amount, gst_amount, total_amount, paid_amount, notes, kind)
      values (r.tenant_id, coalesce((select business_id from public.leads where id = lead), p_biz), lead,
              coalesce((select trim(first_name || ' ' || coalesce(last_name, '')) from public.leads where id = lead), private.zt(d -> 'Contact_Name'), private.zt(d -> 'Account_Name'), 'Zoho customer'),
              (select phone from public.leads where id = lead),
              'ZOHO-' || coalesce(private.zt(d -> 'Invoice_Number'), private.zt(d -> 'Subject'), r.zoho_id),
              coalesce(nullif(d ->> 'Invoice_Date', '')::date, (d ->> 'Created_Time')::date),
              coalesce(private.zn(d -> 'Tax'), 0) > 0,
              coalesce(private.zn(d -> 'Sub_Total'), amt), coalesce(private.zn(d -> 'Tax'), 0), amt,
              case when coalesce(private.zt(d -> 'Status'), '') ~* 'paid' then amt else 0 end,
              'From Zoho' || coalesce(' · ' || private.zt(d -> 'Subject'), ''),
              case when coalesce(private.zn(d -> 'Tax'), 0) > 0 then 'gst' else 'nongst' end)
      returning id into lid;
    end if;

  when 'Calls', 'Tasks' then
    t := 'follow_ups';
    lead := private.zoho_lead_of(r.integration_id, d);
    if lead is null then raise exception 'its lead / contact isn''t in BizDock'; end if;
    who := private.zoho_member(r.integration_id, r.tenant_id, d -> 'Owner');
    if r.module = 'Calls' then
      due := coalesce(nullif(d ->> 'Call_Start_Time', '')::timestamptz, (d ->> 'Created_Time')::timestamptz);
      pending := coalesce(private.zt(d -> 'Call_Status'), '') ~* 'scheduled|overdue';
    else
      due := coalesce((nullif(d ->> 'Due_Date', '') || ' 23:59+05:30')::timestamptz, (d ->> 'Created_Time')::timestamptz);
      pending := coalesce(private.zt(d -> 'Status'), '') !~* 'complet';
    end if;
    st := concat_ws(' · ', private.zt(d -> 'Subject'), private.zt(d -> 'Call_Result'), private.zt(d -> 'Description'));
    if r.local_id is not null and exists (select 1 from public.follow_ups where id = r.local_id) then
      update public.follow_ups set
        status = case when pending then status else 'done' end,
        result_note = coalesce(result_note, nullif(st, '')),
        completed_at = case when pending then completed_at else coalesce(completed_at, nullif(d ->> 'Closed_Time', '')::timestamptz, due) end
       where id = r.local_id;
      lid := r.local_id;
    elsif pending then
      -- the lead keeps one next follow-up: a Zoho one only when it has none
      if exists (select 1 from public.follow_ups where lead_id = lead and status = 'pending') then
        raise exception 'the lead already has a next follow-up';
      end if;
      insert into public.follow_ups (tenant_id, lead_id, assigned_to, due_at, mode, purpose, status, created_by)
      values (r.tenant_id, lead, who, greatest(due, now()), 'call', left(nullif(st, ''), 500), 'pending', who)
      returning id into lid;
    else
      insert into public.follow_ups (tenant_id, lead_id, assigned_to, due_at, mode, status, result_note, completed_at, completed_by, created_by)
      values (r.tenant_id, lead, who, due, case when r.module = 'Calls' then 'call' else 'other' end, 'done', nullif(st, ''),
              coalesce(nullif(d ->> 'Closed_Time', '')::timestamptz, due), who, who)
      returning id into lid;
    end if;

  when 'Notes' then
    t := 'lead_activities';
    lead := private.zoho_lead_of(r.integration_id, d);
    if lead is null then raise exception 'its lead / contact isn''t in BizDock'; end if;
    if r.local_id is not null and exists (select 1 from public.lead_activities where id = r.local_id) then
      update public.lead_activities set note = concat_ws(E'\n', private.zt(d -> 'Note_Title'), private.zt(d -> 'Note_Content')) where id = r.local_id;
      lid := r.local_id;
    else
      insert into public.lead_activities (tenant_id, lead_id, kind, note, member_id, created_at)
      values (r.tenant_id, lead, 'note', concat_ws(E'\n', 'Zoho note', private.zt(d -> 'Note_Title'), private.zt(d -> 'Note_Content')),
              private.zoho_member(r.integration_id, r.tenant_id, d -> 'Owner'), coalesce((d ->> 'Created_Time')::timestamptz, now()))
      returning id into lid;
    end if;

  else
    t := null; lid := null;  -- kept in the copy only
  end case;
end $$;

/**
 * Maps a batch of copied records not mapped yet, module by module (the team first, then products, people, then what
 * hangs on people). A record whose lead hasn't come in yet waits for the next run while people are still coming in.
 */
create or replace function public.zoho_map_batch(p_integration uuid, p_limit int default 2000)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare
  i public.integrations;
  biz uuid;
  r public.zoho_records;
  res record;
  done int := 0;
  errs int := 0;
  waiting boolean;
  order_list text[] := array['Users', 'Products', 'Leads', 'Contacts', 'Deals', 'Invoices', 'Calls', 'Tasks', 'Notes'];
  m text;
  t0 timestamptz := clock_timestamp();
begin
  select * into i from public.integrations where id = p_integration and provider = 'zoho';
  if i.id is null then return jsonb_build_object('error', 'not found'); end if;
  biz := coalesce(nullif(i.config ->> 'business_id', '')::uuid,
                  (select b.id from public.businesses b where b.tenant_id = i.tenant_id order by b.created_at limit 1));
  perform set_config('bizdock.no_workflows', 'on', true);
  foreach m in array order_list loop
    -- people first: activities wait while people are still unmapped
    waiting := m in ('Deals', 'Invoices', 'Calls', 'Tasks', 'Notes') and exists (
      select 1 from public.zoho_records x where x.integration_id = p_integration and x.module in ('Leads', 'Contacts') and x.mapped_at is null);
    if waiting then continue; end if;
    for r in select * from public.zoho_records x where x.integration_id = p_integration and x.module = m and x.mapped_at is null
              order by x.modified_at nulls first limit greatest(p_limit - done, 0) loop
      begin
        select * into res from private.zoho_map_one(r, biz);
        update public.zoho_records set local_table = res.t, local_id = res.lid, mapped_at = now(), map_error = null where id = r.id;
      exception when others then
        update public.zoho_records set mapped_at = now(), map_error = sqlerrm where id = r.id;
        errs := errs + 1;
      end;
      done := done + 1;
      exit when clock_timestamp() - t0 > interval '40 seconds';
    end loop;
    exit when done >= p_limit or clock_timestamp() - t0 > interval '40 seconds';
  end loop;
  -- modules not mapped: marked so they aren't read again
  update public.zoho_records set mapped_at = now() where integration_id = p_integration and mapped_at is null and not (module = any (order_list));
  return jsonb_build_object('mapped', done, 'errors', errs);
end $$;
revoke execute on function public.zoho_map_batch(uuid, int) from public, anon, authenticated;
grant execute on function public.zoho_map_batch(uuid, int) to service_role;

/** a mapped record that failed (e.g. its contact came later): tried again */
create or replace function public.zoho_retry_errors(p_integration uuid)
returns int language sql security definer set search_path to '' as $$
  with u as (update public.zoho_records set mapped_at = null, map_error = null
              where integration_id = p_integration and map_error is not null
                and map_error not like 'no team member%' and map_error not like 'no phone number%' returning 1)
  select count(*)::int from u
$$;
revoke execute on function public.zoho_retry_errors(uuid) from public, anon, authenticated;
grant execute on function public.zoho_retry_errors(uuid) to service_role;

/** what came in, per module, for System Connections */
create or replace function public.zoho_status(p_tenant uuid)
returns table (module text, label text, copied int, mapped int, errors int, full_done boolean, last_error text)
language sql stable security definer set search_path to '' as $$
  select s.module, s.label,
         (select count(*)::int from public.zoho_records r where r.integration_id = s.integration_id and r.module = s.module),
         (select count(*)::int from public.zoho_records r where r.integration_id = s.integration_id and r.module = s.module and r.local_id is not null),
         (select count(*)::int from public.zoho_records r where r.integration_id = s.integration_id and r.module = s.module and r.map_error is not null),
         s.full_done, s.last_error
    from public.zoho_sync_state s
   where s.tenant_id = p_tenant and s.api_supported and private.has_permission(p_tenant, 'settings', 'edit')
   order by array_position(array['Users','Products','Leads','Contacts','Deals','Invoices','Calls','Tasks','Notes'], s.module) nulls last, s.module
$$;
grant execute on function public.zoho_status(uuid) to authenticated;

-- the run every minute also while copied records are still waiting to be mapped
do $$
begin
  perform cron.unschedule('zoho-sync') where exists (select 1 from cron.job where jobname = 'zoho-sync');
  perform cron.schedule('zoho-sync', '* * * * *', $c$
    select private.kick_zoho()
     where exists (select 1 from public.integrations i where i.provider = 'zoho' and i.is_enabled and coalesce(i.config->>'refresh_token', '') <> '')
       and (extract(minute from now())::int % 15 = 0
            or exists (select 1 from public.zoho_sync_state s where not s.full_done and s.api_supported)
            or exists (select 1 from public.zoho_records r where r.mapped_at is null)
            or exists (select 1 from public.integrations i where i.provider = 'zoho' and i.is_enabled and coalesce(i.config->>'refresh_token', '') <> ''
                        and not exists (select 1 from public.zoho_sync_state s where s.integration_id = i.id)))
  $c$);
end $$;
