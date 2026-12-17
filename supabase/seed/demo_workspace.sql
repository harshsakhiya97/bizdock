-- BizDock Demo workspace (bizdock.in/demo/, the app shown to Zoom, Google and Meta reviewers): sample data for every
-- screen. Adds rows only, to the demo workspace only. Runs once: it stops if the demo funnel is already there.
-- Ad accounts have no connection (integration_id null), so the ad pulls skip them; the sample mailbox has config.demo,
-- so tenant-mail never reads or sends from it; recordings are marked copied / done so no copying or AI runs on them.
do $seed$
declare
  t uuid := 'b6618211-eb8e-4ebc-a8bc-83820f041aa7';
  biz uuid;
  me uuid;                      -- zoomreview@bizdock.in's member row
  f uuid := gen_random_uuid();  -- the funnel
  s_new uuid := gen_random_uuid(); s_con uuid := gen_random_uuid(); s_call uuid := gen_random_uuid(); s_won uuid := gen_random_uuid(); s_lost uuid := gen_random_uuid();
  src_fb uuid; src_g uuid;
  ma uuid := gen_random_uuid();  -- Meta ad account
  ga uuid := gen_random_uuid();  -- Google Ads account
  mb uuid := gen_random_uuid();  -- mailbox
  m1 uuid := gen_random_uuid(); m2 uuid := gen_random_uuid(); m3 uuid := gen_random_uuid(); m4 uuid := gen_random_uuid(); m5 uuid := gen_random_uuid(); m6 uuid := gen_random_uuid();
  r1 uuid := gen_random_uuid(); r2 uuid := gen_random_uuid(); r3 uuid := gen_random_uuid();
  yt uuid := gen_random_uuid(); ig uuid := gen_random_uuid(); fb uuid := gen_random_uuid();
  today date := (now() at time zone 'Asia/Kolkata')::date;
  firsts text[] := array['Ananya','Vihaan','Ishita','Arjun','Meera','Reyansh','Tara','Advait','Kiara','Neel','Riya','Kabir','Myra','Dhruv','Anika','Yash','Zoya','Aryan','Nisha','Parth','Sanya','Rehan','Avni','Ishaan','Pooja','Karan','Simran','Om','Navya','Laksh','Trisha','Dev','Aisha','Krish','Mahi','Veer','Siya','Rudra','Jiya','Atharv'];
  lasts text[] := array['Sharma','Patel','Reddy','Gupta','Joshi','Kapoor','Menon','Rao','Bose','Malhotra','Desai','Pillai','Chopra','Agarwal','Kulkarni','Bhat','Saxena','Ghosh','Mishra','Verma'];
  cities text[] := array['Mumbai','Pune','Bengaluru','Delhi','Ahmedabad','Hyderabad','Chennai','Jaipur'];
  ads text[] := array['Video – Free call','Carousel – 3 results','Image – Testimonial','Reel – Founder story'];
  i int; d date; lid uuid; st uuid; fbLead boolean; lead_ids uuid[] := '{}'; th uuid;
begin
  if exists (select 1 from public.funnels where tenant_id = t and name = 'Free Consultation') then
    raise notice 'Demo data already there: nothing added.';
    return;
  end if;
  select id into biz from public.businesses where tenant_id = t order by created_at limit 1;
  select m.id into me from public.tenant_members m join auth.users u on u.id = m.user_id where m.tenant_id = t and u.email = 'zoomreview@bizdock.in';
  select id into src_fb from public.lead_sources where tenant_id = t and name = 'Facebook';
  select id into src_g from public.lead_sources where tenant_id = t and name = 'Google';

  -- ---------- funnel, stages ----------
  insert into public.funnels (id, tenant_id, business_id, name, type, description, is_active, meta_tags, google_tags, assign_mode)
  values (f, t, biz, 'Free Consultation', 'lead_gen', 'Facebook and Google ads → free 30-minute consultation on Zoom', true, array['Consultation'], array['Consultation'], 'none');
  insert into public.funnel_stages (id, tenant_id, funnel_id, name, color, kind, sort_order) values
    (s_new, t, f, 'New', '#6366f1', 'open', 1), (s_con, t, f, 'Contacted', '#0891b2', 'open', 2), (s_call, t, f, 'Call booked', '#ca8a04', 'open', 3),
    (s_won, t, f, 'Won', '#16a34a', 'won', 4), (s_lost, t, f, 'Lost', '#dc2626', 'lost', 5);

  -- ---------- leads: 40 from the ads (Facebook / Google), the 5 existing ones put in the funnel ----------
  for i in 1..40 loop
    lid := gen_random_uuid();
    fbLead := i % 5 <> 0 and i % 3 <> 0;
    st := case when i % 9 = 0 then s_won when i % 11 = 0 then s_lost when i % 4 = 0 then s_call when i % 3 = 0 then s_con else s_new end;
    insert into public.leads (id, tenant_id, business_id, funnel_id, stage_id, first_name, last_name, phone, whatsapp, email, city, source_id, temperature,
                              utm_source, utm_medium, utm_campaign, utm_term, utm_content, gclid, owner_id, created_by, created_at, stage_changed_at, lead_direction)
    values (lid, t, biz, f, st, firsts[i], lasts[1 + (i * 7) % 20], '+9198' || lpad((10000000 + i * 137731 % 89999999)::text, 8, '0'), null,
            lower(firsts[i]) || '.' || lower(lasts[1 + (i * 7) % 20]) || '@example.com', cities[1 + i % 8],
            case when fbLead then src_fb else src_g end,
            case when st = s_won then 'closed' when st = s_lost then 'not_interested' when i % 4 = 0 then 'hot' when i % 3 = 0 then 'warm' else 'new' end,
            case when fbLead then 'facebook' else 'google' end, case when fbLead then 'paid_social' else 'cpc' end,
            case when fbLead then 'Consultation – Leads – Dec' else 'Consultation – Search' end,
            case when fbLead then (case when i % 2 = 0 then 'Business owners 25-45' else 'Lookalike – past clients' end) else null end,
            case when fbLead then ads[1 + i % 4] else null end,
            case when fbLead then null else 'Cj0KCQiA' || md5(i::text) end,
            me, me, (today - (i * 3 % 29)) + time '10:00' + (i * 17 % 480) * interval '1 minute' - interval '5 hours 30 minutes',
            now() - (i % 10) * interval '1 day', 'inbound');
    lead_ids := lead_ids || lid;
  end loop;
  update public.leads set funnel_id = f, stage_id = s_call, source_id = coalesce(source_id, src_fb), owner_id = coalesce(owner_id, me)
   where tenant_id = t and funnel_id is null;

  -- ---------- Facebook Ads: one account, campaign, 2 ad sets, 4 ads, 30 days ----------
  insert into public.meta_ad_accounts (id, tenant_id, integration_id, act_id, name, currency, timezone, account_status, business_name, is_enabled, gst_rate, synced_until, last_sync_at, lock_until)
  values (ma, t, null, 'act_100000000000001', 'Demo Consulting – Ads', 'INR', 'Asia/Kolkata', 1, 'Demo Consulting', true, 18, today, now(), '2099-01-01');
  insert into public.meta_campaigns (tenant_id, campaign_id, account_id, name, status, effective_status, objective, created_time, daily_budget)
  values (t, '120200000000000001', ma, 'Consultation – Leads – Dec', 'ACTIVE', 'ACTIVE', 'OUTCOME_LEADS', now() - interval '35 days', 1500);
  insert into public.meta_adsets (tenant_id, adset_id, campaign_id, account_id, name, status, effective_status, daily_budget) values
    (t, '120200000000000011', '120200000000000001', ma, 'Business owners 25-45', 'ACTIVE', 'ACTIVE', 800),
    (t, '120200000000000012', '120200000000000001', ma, 'Lookalike – past clients', 'ACTIVE', 'ACTIVE', 700);
  insert into public.meta_ads (tenant_id, ad_id, adset_id, campaign_id, account_id, name, status, effective_status) values
    (t, '120200000000000101', '120200000000000011', '120200000000000001', ma, ads[1], 'ACTIVE', 'ACTIVE'),
    (t, '120200000000000102', '120200000000000011', '120200000000000001', ma, ads[2], 'ACTIVE', 'ACTIVE'),
    (t, '120200000000000103', '120200000000000012', '120200000000000001', ma, ads[3], 'ACTIVE', 'ACTIVE'),
    (t, '120200000000000104', '120200000000000012', '120200000000000001', ma, ads[4], 'PAUSED', 'PAUSED');
  insert into public.meta_names (tenant_id, level, object_id, name) values
    (t, 'campaign', '120200000000000001', 'Consultation – Leads – Dec'),
    (t, 'adset', '120200000000000011', 'Business owners 25-45'), (t, 'adset', '120200000000000012', 'Lookalike – past clients'),
    (t, 'ad', '120200000000000101', ads[1]), (t, 'ad', '120200000000000102', ads[2]), (t, 'ad', '120200000000000103', ads[3]), (t, 'ad', '120200000000000104', ads[4]);
  for d in select generate_series(today - 29, today, interval '1 day')::date loop
    insert into public.meta_insights (tenant_id, account_id, day, campaign_id, adset_id, ad_id, spend, impressions, reach, frequency, clicks, link_clicks, ctr, cpc, cpm, landing_page_views, leads)
    select t, ma, d, '120200000000000001', x.adset, x.ad,
           round((x.base + (extract(doy from d)::int * x.k) % 160)::numeric, 2),
           (x.base * 14 + (extract(doy from d)::int * 37 * x.k) % 900)::int,
           (x.base * 11 + (extract(doy from d)::int * 29 * x.k) % 700)::int, 1.3,
           (x.base / 9 + (extract(doy from d)::int * x.k) % 14)::int, (x.base / 11 + (extract(doy from d)::int * x.k) % 11)::int,
           1.4, 11.5, 92, (x.base / 14 + (extract(doy from d)::int * x.k) % 8)::int, ((extract(doy from d)::int + x.k) % 3)::int
      from (values ('120200000000000011', '120200000000000101', 420, 3), ('120200000000000011', '120200000000000102', 310, 5),
                   ('120200000000000012', '120200000000000103', 360, 7), ('120200000000000012', '120200000000000104', case when d > today - 10 then 0 else 180 end, 2)) x(adset, ad, base, k)
     where x.base > 0;
  end loop;
  -- (a trigger links campaigns to the funnel by its tags; add the link only if it didn't)
  insert into public.funnel_ad_links (tenant_id, funnel_id, campaign_id) select t, f, '120200000000000001'
   where not exists (select 1 from public.funnel_ad_links where tenant_id = t and campaign_id = '120200000000000001');

  -- ---------- Google Ads: one account, Search campaign, 30 days ----------
  insert into public.google_ad_accounts (id, tenant_id, integration_id, customer_id, name, currency, timezone, is_manager, is_enabled, gst_rate, synced_until, last_sync_at, lock_until)
  values (ga, t, null, '1234567890', 'Demo Consulting – Google Ads', 'INR', 'Asia/Kolkata', false, true, 18, today, now(), '2099-01-01');
  insert into public.google_campaigns (tenant_id, campaign_id, account_id, name, status, channel, start_date, daily_budget)
  values (t, '21000000001', ga, 'Consultation – Search', 'ENABLED', 'SEARCH', today - 40, 1200);
  insert into public.google_ad_groups (tenant_id, ad_group_id, campaign_id, account_id, name, status)
  values (t, '151000000001', '21000000001', ga, 'Business consultant near me', 'ENABLED');
  insert into public.google_ads (tenant_id, ad_id, ad_group_id, campaign_id, account_id, name, type, status, final_urls, headlines, descriptions)
  values (t, '690000000001', '151000000001', '21000000001', ga, 'Free 30-min consultation', 'RESPONSIVE_SEARCH_AD', 'ENABLED',
          '["https://example.com/consultation"]', '["Free 30-Minute Consultation","Grow Your Business Faster","Book on Zoom Today"]', '["Talk to an expert about leads, ads and sales. No cost, no obligation."]');
  for d in select generate_series(today - 29, today, interval '1 day')::date loop
    insert into public.google_insights (tenant_id, account_id, level, day, campaign_id, ad_group_id, ad_id, spend, impressions, clicks, conversions)
    select t, ga, lv.level, d, '21000000001', lv.g, lv.a, round((640 + (extract(doy from d)::int * 13) % 260)::numeric, 2),
           (2100 + (extract(doy from d)::int * 71) % 900)::int, (64 + (extract(doy from d)::int * 7) % 40)::int, ((extract(doy from d)::int % 4) + 1)::numeric
      from (values ('campaign', '', ''), ('ad_group', '151000000001', ''), ('ad', '151000000001', '690000000001')) lv(level, g, a);
  end loop;
  insert into public.funnel_google_links (tenant_id, funnel_id, campaign_id) select t, f, '21000000001'
   where not exists (select 1 from public.funnel_google_links where tenant_id = t and campaign_id = '21000000001');

  -- ---------- My Calendar: Zoom meetings (3 done with recordings, 3 coming); no zoom.us link, so nothing looks them up on Zoom ----------
  insert into public.meetings (id, tenant_id, business_id, lead_id, kind, title, meeting_date, start_time, end_time, mode, link, status, outcome_note, created_by, assigned_to, members, agenda, needs_registration, reg_questions, rec_state, attendance_checked) values
    (m1, t, biz, lead_ids[4], 'lead', 'Free consultation – ' || firsts[4] || ' ' || lasts[1 + (4 * 7) % 20], today - 6, '11:00', '11:30', 'online', null, 'done',
       'Interested in the 3-month growth plan; sending the proposal.', me, me, array[me], 'Understand the business, current lead flow and ad spend; suggest next steps.', false, '[]'::jsonb, 'done', true),
    (m2, t, biz, lead_ids[8], 'lead', 'Free consultation – ' || firsts[8] || ' ' || lasts[1 + (8 * 7) % 20], today - 3, '16:00', '16:45', 'online', null, 'done',
       'Wants Google Ads only; follow up next week.', me, me, array[me], 'Review Google Ads account and landing page.', false, '[]'::jsonb, 'done', true),
    (m3, t, null, null, 'team', 'Monthly growth webinar: Leads to sales', today - 1, '18:00', '19:00', 'online', null, 'done',
       null, me, me, array[me], 'Live webinar for new leads: how we turn ad leads into booked calls. Q&A at the end.', true,
       '[{"title":"What is your business?","type":"short"},{"title":"Monthly ad budget","type":"single","answers":["Under ₹25,000","₹25,000–₹1 lakh","Above ₹1 lakh"]}]'::jsonb, 'done', true),
    (m4, t, biz, lead_ids[12], 'lead', 'Proposal review – ' || firsts[12] || ' ' || lasts[1 + (12 * 7) % 20], today + 1, '12:00', '12:30', 'online', null, 'scheduled',
       null, me, me, array[me], 'Walk through the proposal and pricing.', false, '[]'::jsonb, null, false),
    (m5, t, null, null, 'team', 'Weekly sales review', today + 2, '10:00', '10:30', 'online', null, 'scheduled',
       null, me, me, array[me], 'Pipeline, follow-ups and this week''s calls.', false, '[]'::jsonb, null, false),
    (m6, t, biz, lead_ids[16], 'lead', 'Free consultation – ' || firsts[16] || ' ' || lasts[1 + (16 * 7) % 20], today + 4, '15:00', '15:30', 'online', null, 'scheduled',
       null, me, me, array[me], 'First call: goals and budget.', false, '[]'::jsonb, null, false);

  -- recordings: transcript (Zoom's and BizDock's AI one), AI summary, notes
  insert into public.meeting_recordings (id, tenant_id, meeting_id, source, title, recorded_at, duration_sec, copy_status, ai_status, ai_at, transcript, zoom_transcript, summary, notes, note_added, bz_status, bz_at, drive_status) values
    (r1, t, m1, 'zoom', 'Free consultation', (today - 6) + time '05:31', 1712, 'done', 'done', now() - interval '6 days',
     E'[00:00] Host: Hi, thanks for joining. Tell me a little about your business.\n[00:12] Guest: We run a small interior design studio in Pune. Most clients come from referrals.\n[01:05] Host: And have you tried ads before?\n[01:09] Guest: A little on Instagram, but the leads never turned into site visits.\n[03:40] Host: That usually means the follow-up is the gap, not the ad. We reply within five minutes and book a call straight from the form.\n[08:15] Guest: How much would we need to spend?\n[08:22] Host: Around ₹30,000 a month to start, with a clear cost per booked call we track every week.\n[26:30] Guest: Sounds good. Please send the proposal.\n[27:58] Host: Will do. Thanks!',
     E'00:00:00 Host: Hi, thanks for joining. Tell me a little about your business.\n00:00:12 Guest: We run a small interior design studio in Pune.\n00:08:15 Guest: How much would we need to spend?\n00:26:30 Guest: Sounds good. Please send the proposal.',
     E'**Summary**\n- Interior design studio in Pune; most clients come from referrals.\n- Tried Instagram ads; leads did not convert to site visits (follow-up gap).\n- Suggested budget: about ₹30,000 per month, tracked by cost per booked call.\n\n**Next steps**\n- Send the 3-month growth proposal.\n- Follow up in 2 days.',
     'Send proposal by Friday.', true, 'done', now(), 'skipped'),
    (r2, t, m2, 'zoom', 'Free consultation', (today - 3) + time '10:32', 2405, 'done', 'done', now() - interval '3 days',
     E'[00:00] Host: Welcome! You mentioned Google Ads?\n[00:09] Guest: Yes, we sell accounting software. Search ads bring traffic but the cost per lead is high.\n[05:20] Host: Your campaign targets broad keywords. Let''s move budget to "GST software for small business" and similar phrases.\n[18:44] Guest: Can you also fix the landing page?\n[19:01] Host: Yes, a shorter form will help.\n[38:10] Guest: Let''s talk again next week.',
     null,
     E'**Summary**\n- Accounting software company; Google Search ads have a high cost per lead.\n- Broad keywords are wasting budget; move to specific phrases.\n- Landing page form is too long.\n\n**Next steps**\n- Share keyword plan.\n- Follow-up call next week.',
     null, true, 'done', now(), 'skipped'),
    (r3, t, m3, 'zoom', 'Monthly growth webinar', (today - 1) + time '12:31', 3540, 'done', 'done', now() - interval '20 hours',
     E'[00:00] Host: Welcome everyone to this month''s growth webinar.\n[02:10] Host: Today: three steps from an ad lead to a booked call.\n[12:30] Host: Step one, reply in five minutes. Step two, book the call in the first message. Step three, remind them twice.\n[41:00] Host: Let''s take your questions.\n[58:20] Host: Thanks for joining, the recording will be shared.',
     E'00:00:00 Host: Welcome everyone to this month''s growth webinar.\n00:41:00 Host: Let''s take your questions.',
     E'**Summary**\n- 3 steps from ad lead to booked call: reply in 5 minutes, book in the first message, remind twice.\n- 18 people attended; 6 questions in Q&A.\n\n**Popular questions**\n- What budget should a small business start with?\n- Facebook or Google first?',
     'Share the recording with registrants.', true, 'done', now(), 'skipped');

  -- attendance, Q&A, chat, poll
  insert into public.zoom_attendance (tenant_id, meeting_id, lead_id, name, email, join_time, leave_time, minutes, sessions) values
    (t, m1, lead_ids[4], firsts[4] || ' ' || lasts[1 + (4 * 7) % 20], lower(firsts[4]) || '.' || lower(lasts[1 + (4 * 7) % 20]) || '@example.com', (today - 6) + time '05:30', (today - 6) + time '05:59', 29, 1),
    (t, m1, null, 'Demo Host', 'zoomreview@bizdock.in', (today - 6) + time '05:29', (today - 6) + time '06:00', 31, 1),
    (t, m2, lead_ids[8], firsts[8] || ' ' || lasts[1 + (8 * 7) % 20], lower(firsts[8]) || '.' || lower(lasts[1 + (8 * 7) % 20]) || '@example.com', (today - 3) + time '10:31', (today - 3) + time '11:12', 41, 1),
    (t, m2, null, 'Demo Host', 'zoomreview@bizdock.in', (today - 3) + time '10:30', (today - 3) + time '11:13', 43, 1);
  for i in 1..18 loop
    insert into public.zoom_attendance (tenant_id, meeting_id, lead_id, name, email, join_time, leave_time, minutes, sessions)
    values (t, m3, lead_ids[i + 10], firsts[i + 10] || ' ' || lasts[1 + ((i + 10) * 7) % 20], lower(firsts[i + 10]) || '.' || lower(lasts[1 + ((i + 10) * 7) % 20]) || '@example.com',
            (today - 1) + time '12:30' + (i % 6) * interval '1 minute', (today - 1) + time '13:30' - (i % 9) * interval '3 minutes', 60 - (i % 6) - (i % 9) * 3, 1 + (i % 7 = 0)::int);
  end loop;
  insert into public.zoom_comments (tenant_id, meeting_id, lead_id, kind, name, email, body, answer, said_at) values
    (t, m3, lead_ids[11], 'qa', firsts[11], null, 'What budget should a small business start with?', 'Start with ₹500–₹1,000 a day and track cost per booked call for two weeks.', (today - 1) + time '13:12'),
    (t, m3, lead_ids[12], 'qa', firsts[12], null, 'Facebook or Google first?', 'If people search for what you sell, Google first; otherwise Facebook / Instagram.', (today - 1) + time '13:15'),
    (t, m3, lead_ids[13], 'qa', firsts[13], null, 'How fast should we reply to a lead?', 'Within five minutes: an automatic WhatsApp plus a call.', (today - 1) + time '13:18'),
    (t, m3, lead_ids[14], 'qa', firsts[14], null, 'Do you work with real estate?', 'Yes, the same steps work for site visits.', (today - 1) + time '13:21'),
    (t, m3, lead_ids[15], 'chat', firsts[15], null, 'Hello from Bengaluru!', null, (today - 1) + time '12:33'),
    (t, m3, lead_ids[16], 'chat', firsts[16], null, 'Very useful, thank you.', null, (today - 1) + time '13:25'),
    (t, m3, null, 'chat', 'Demo Host', null, 'The slides will be emailed after the session.', null, (today - 1) + time '13:27'),
    (t, m3, null, 'poll', 'Poll: Where do most of your leads come from?', null, 'Instagram 44% · Facebook 28% · Google 17% · Referrals 11%', null, (today - 1) + time '12:50');
  insert into public.meeting_registrations (tenant_id, meeting_id, lead_id, zoom_registrant_id, first_name, last_name, email, phone, answers, join_url, registered_at)
  select t, m3, lead_ids[g.n + 8], 'demo-reg-' || g.n, firsts[g.n + 8], lasts[1 + ((g.n + 8) * 7) % 20], lower(firsts[g.n + 8]) || '.' || lower(lasts[1 + ((g.n + 8) * 7) % 20]) || '@example.com',
         '+9198' || lpad((10000000 + (g.n + 8) * 137731 % 89999999)::text, 8, '0'),
         jsonb_build_object('What is your business?', (array['Interior design','Coaching','Real estate','Clinic','Software','Bakery'])[1 + g.n % 6], 'Monthly ad budget', (array['Under ₹25,000','₹25,000–₹1 lakh','Above ₹1 lakh'])[1 + g.n % 3]),
         'https://zoom.us/w/81234560003?tk=demo' || g.n, (today - 5) + (g.n * 23) * interval '1 minute'
    from generate_series(1, 24) g(n);

  -- ---------- Email: a sample Gmail mailbox (read only) ----------
  insert into public.integrations (id, tenant_id, provider, label, config, status, is_enabled, connected_by)
  values (mb, t, 'email', 'hello@democonsulting.in',
          jsonb_build_object('kind', 'gmail', 'email', 'hello@democonsulting.in', 'display_name', 'Demo Consulting', 'demo', 'true', 'last_synced_at', now(), 'signature', 'Team Demo Consulting'),
          'connected', true, me);
  insert into public.tenant_mail_labels (integration_id, tenant_id, ext_id, name, type, color) values
    (mb, t, 'Label_1', 'Leads', 'user', '#b9e4d0'), (mb, t, 'Label_2', 'Clients', 'user', '#c9daf8'), (mb, t, 'Label_3', 'Follow up', 'user', '#fce8b3'), (mb, t, 'IMPORTANT', 'Important', 'system', null);
  -- (lead #, subject, their message, our reply or null, labels, unread, archived, starred, days ago)
  for i, th in select x.n, gen_random_uuid() from (select generate_series(1, 9) n) x loop
    declare
      k int := (array[4, 8, 12, 2, 20, 9, 25, 30, 18])[i];
      subj text := (array['Re: Proposal for the 3-month plan', 'Keyword plan for Google Ads', 'Question about pricing', 'Can we move our call?', 'Thanks for the webinar!', 'Invoice for December', 'Landing page feedback', 'Interested in Instagram ads', 'Meeting notes'])[i];
      theirs text := (array[
        'Hi, thanks for the call. Could you send the proposal with the monthly fee and what is included?',
        'Hello, as discussed, please share the keyword plan. We want to start next Monday.',
        'Hi team, is the consultation really free? And what does the 3-month plan cost?',
        'Hi, something came up. Can we move our call to Thursday at 4 pm?',
        'The webinar was very useful. Do you share the slides?',
        'Please send the invoice for December with our GST number.',
        'We looked at the new landing page. The form is much shorter now, nice! Two small changes attached.',
        'We sell handmade jewellery. Can you help with Instagram ads?',
        'Sharing my notes from today''s call so we are on the same page.'])[i];
      ours text := (array[
        'Hi, attached is the proposal. The plan is ₹45,000 per month including ad management, landing page and weekly reports.',
        'Here is the keyword plan. We will move budget to the 12 phrases marked in green.',
        null,
        'Sure, Thursday 4 pm works. I have moved the Zoom meeting.',
        'Thank you for joining! The slides and the recording are linked here.',
        null, null, null, null])[i];
      lbl text[] := (array[array['Label_2','IMPORTANT'], array['Label_2',''], array['Label_1',''], array['Label_3',''], array['Label_1',''], array['Label_2',''], array['Label_2','Label_3'], array['Label_1',''], array['','']])[i:i];
      ago int := (array[1, 2, 0, 3, 1, 6, 4, 0, 9])[i];
      who text := firsts[k] || ' ' || lasts[1 + (k * 7) % 20];
      addr text := lower(firsts[k]) || '.' || lower(lasts[1 + (k * 7) % 20]) || '@example.com';
      unread boolean := i in (3, 8, 7);
      when_in timestamptz := now() - ago * interval '1 day' - (i * 47) * interval '1 minute';
    begin
      lbl := array_remove(array(select unnest(lbl)), '');
      insert into public.tenant_mail_threads (id, tenant_id, integration_id, ext_thread_id, subject, participants, last_message_at, archived, starred, lead_id)
      values (th, t, mb, 'demo-thread-' || i, subj, who, when_in, i = 9, i in (1, 7), lead_ids[k]);
      insert into public.tenant_mail_messages (tenant_id, integration_id, thread_id, folder, ext_id, message_id, from_name, from_email, to_list, subject, text_body, snippet, sent_at, is_read, labels)
      values (t, mb, th, 'inbox', 'demo-in-' || i, '<demo-in-' || i || '@example.com>', who, addr,
              jsonb_build_array(jsonb_build_object('name', 'Demo Consulting', 'address', 'hello@democonsulting.in')), subj,
              'Hi,' || E'\n\n' || theirs || E'\n\nRegards,\n' || who, left(theirs, 180), when_in, not unread,
              lbl || case when i = 9 then array[]::text[] else array['INBOX'] end || case when unread then array['UNREAD'] else array[]::text[] end || case when i in (1, 7) then array['STARRED'] else array[]::text[] end);
      if ours is not null then
        insert into public.tenant_mail_messages (tenant_id, integration_id, thread_id, folder, ext_id, message_id, in_reply_to, from_name, from_email, to_list, subject, text_body, snippet, sent_at, is_read, labels, sent_by)
        values (t, mb, th, 'sent', 'demo-out-' || i, '<demo-out-' || i || '@democonsulting.in>', '<demo-in-' || i || '@example.com>', 'Demo Consulting', 'hello@democonsulting.in',
                jsonb_build_array(jsonb_build_object('name', who, 'address', addr)), 'Re: ' || regexp_replace(subj, '^Re: ', ''),
                'Hi ' || firsts[k] || ',' || E'\n\n' || ours || E'\n\nTeam Demo Consulting', left(ours, 180), when_in + interval '2 hours', true, array['SENT'], me);
      end if;
      perform public.tenant_mail_refresh_thread(th);
    end;
  end loop;
  -- one email only sent (no reply yet)
  th := gen_random_uuid();
  insert into public.tenant_mail_threads (id, tenant_id, integration_id, ext_thread_id, subject, participants, last_message_at, lead_id)
  values (th, t, mb, 'demo-thread-10', 'Your free consultation is booked', firsts[16] || ' ' || lasts[1 + (16 * 7) % 20], now() - interval '5 hours', lead_ids[16]);
  insert into public.tenant_mail_messages (tenant_id, integration_id, thread_id, folder, ext_id, message_id, from_name, from_email, to_list, subject, text_body, snippet, sent_at, is_read, labels, sent_by)
  values (t, mb, th, 'sent', 'demo-out-10', '<demo-out-10@democonsulting.in>', 'Demo Consulting', 'hello@democonsulting.in',
          jsonb_build_array(jsonb_build_object('name', firsts[16] || ' ' || lasts[1 + (16 * 7) % 20], 'address', lower(firsts[16]) || '.' || lower(lasts[1 + (16 * 7) % 20]) || '@example.com')),
          'Your free consultation is booked', E'Hi ' || firsts[16] || E',\n\nYour free 30-minute consultation is booked. The Zoom link is in the calendar invite.\n\nTeam Demo Consulting',
          'Your free 30-minute consultation is booked. The Zoom link is in the calendar invite.', now() - interval '5 hours', true, array['SENT'], me);
  perform public.tenant_mail_refresh_thread(th);

  -- ---------- Social Media Tracker: YouTube, Instagram, Facebook ----------
  insert into public.social_accounts (id, tenant_id, platform, handle, url, label, mine, main, grp, status, synced_at, profile, source, created_by, created_at, goal, goal_by) values
    (yt, t, 'youtube', '@democonsulting', 'https://www.youtube.com/@democonsulting', 'Demo Consulting', true, true, null, 'ok', now(), '{"name":"Demo Consulting","bio":"Marketing tips for small businesses"}', 'youtube', null, now() - interval '40 days', 15000, today + 90),
    (ig, t, 'instagram', 'democonsulting', 'https://www.instagram.com/democonsulting', 'Demo Consulting', true, true, null, 'ok', now(), '{"name":"Demo Consulting","bio":"Leads → booked calls · Free consultation ↓"}', 'meta', null, now() - interval '40 days', 25000, today + 90),
    (fb, t, 'facebook', 'democonsulting', 'https://www.facebook.com/democonsulting', 'Demo Consulting', true, true, null, 'ok', now(), '{"name":"Demo Consulting"}', 'meta-page', null, now() - interval '40 days', null, null);
  for d in select generate_series(today - 29, today, interval '1 day')::date loop
    i := (d - (today - 29));
    insert into public.social_snaps (tenant_id, account_id, day, followers, posts, views, avg_views, avg_likes, eng_rate, posts_7d) values
      (t, yt, d, 11800 + i * 61 + (i * 13) % 40, 142 + i / 4, 1840000 + i * 9300, 6100 + (i * 37) % 900, 310 + (i * 11) % 60, 4.8, 2),
      (t, ig, d, 18600 + i * 142 + (i * 29) % 90, 512 + i / 2, null, 9400 + (i * 53) % 2100, 640 + (i * 17) % 140, 6.1, 4),
      (t, fb, d, 7400 + i * 18 + (i * 7) % 15, 388 + i / 3, null, 1200 + (i * 19) % 300, 85 + (i * 5) % 20, 2.3, 3);
  end loop;
  for i in 1..8 loop
    insert into public.social_posts (tenant_id, account_id, post_key, url, text, posted_at, views, likes, comments, shares) values
      (t, yt, 'yt-demo-' || i, 'https://www.youtube.com/@democonsulting', (array['How to get 50 leads a month on ₹30,000','Facebook vs Google ads for local business','The 5-minute reply rule','Landing pages that convert','Our client got 3x site visits','Retargeting explained','Budget planning for ads','Live Q&A: ads and sales'])[i],
       now() - (i * 3) * interval '1 day', 4200 + i * 860, 210 + i * 31, 18 + i * 3, 12 + i),
      (t, ig, 'ig-demo-' || i, 'https://www.instagram.com/democonsulting', (array['3 hooks that stop the scroll','Before / after: landing page','Client story: interior studio','Reply in 5 minutes','Carousel: ad budget guide','Behind the scenes','Myth: more budget = more sales','Free consultation this week'])[i],
       now() - (i * 2) * interval '1 day', 8800 + i * 1430, 520 + i * 77, 34 + i * 6, 41 + i * 5),
      (t, fb, 'fb-demo-' || i, 'https://www.facebook.com/democonsulting', (array['Webinar this Friday','New case study','Tips for small business owners','We are hiring','Free consultation slots','Holiday hours','Client review','Team photo'])[i],
       now() - (i * 4) * interval '1 day', 900 + i * 140, 60 + i * 9, 6 + i, 4 + i);
  end loop;

  raise notice 'Demo data added.';
end $seed$;
