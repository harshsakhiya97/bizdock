export type Release = {
  version: string
  /** ISO date, e.g. 2026-10-08 */
  date: string
  title: string
  summary?: string
  new?: string[]
  improved?: string[]
  fixed?: string[]
  removed?: string[]
}

// Newest first. The first entry is shown as "Current".
export const releases: Release[] = [
  {
    version: '1.41',
    date: '2027-01-02',
    title: 'Weekly targets & progress report (WhatsApp)',
    new: [
      'crm_weekly_targets(tenant, week end, studio business, podcast business): the 7 days ending that date: studio collection, studio rent, studio ads spent (Facebook + Google of its funnels); podcast collection, token / advance received, balance in pipeline (pending payments), leads, meetings held, closings (unpaid ones marked payment pending).',
      'workflow-runner: Get CRM report with period week fills wk_range, wk_studio_collection, wk_studio_rent, wk_studio_ads, wk_pp_collection, wk_pp_token, wk_pp_balance, wk_pp_leads, wk_pp_meetings, wk_pp_closings.',
      'Every-day-at-a-time workflows can run only on some weekdays (trigger weekdays, 0 = Sunday).',
    ],
  },
  {
    version: '1.40',
    date: '2027-01-02',
    title: 'Parikshit 0.79: Zoho CRM connection, Zoom meeting sync',
    new: [
      'Zoho CRM (System Connections, allowed per workspace in Tenants → connections): function zoho (Self Client OAuth, copy of every module into zoho_records / zoho_sync_state, cron zoho-sync), zoho_map_batch maps into leads, products, purchases, invoices, follow-ups, notes, members; lead-added workflows skipped for imports (bizdock.no_workflows); zoho_status for the card.',
      'Zoom meetings made in Zoom: meetings.zoom_sync, zoom_meeting_upsert (host by email, else Owner; each occurrence; cancels deleted ones), zoom actions meetings_sync (cron zoom-meetings-sync, every 15 min), meeting_event (zoom-webhook meeting.created / updated / deleted), account_meetings / account_meetings_import; meetings read policy: synced ones only for host, Owner, HR, support.',
    ],
  },
  {
    version: '1.39',
    date: '2027-01-02',
    title: 'Pride 1.13: finished webinar dates in green',
    improved: [
      'Pride My Calendar: a finished webinar date is green like a done meeting, without stripes.',
    ],
  },
  {
    version: '1.38',
    date: '2027-01-02',
    title: 'Parikshit 0.78: bulk assign, Coaching Add lead form, lead ownership on',
    improved: [
      'Parikshit: workspace flag lead-claim switched on (tenants.extra_pages): lead_scope own → team, so members see unassigned + own leads; follow-ups and Callyzer calls claim a lead.',
    ],
  },
  {
    version: '1.37',
    date: '2026-12-29',
    title: 'Pride AI (data chat), CRM daily reports',
    new: [
      'pride-ai function: chat about a workspace’s data with Claude (run_sql tool on the read-only ai_data views through ai_data_query, as the asker: their own row rules apply); every Claude key is tried in turn (no credit → the next); clean_speech turns the mic’s text into English letters with the workspace’s names.',
      'ai_data schema (views: leads, follow_ups, meetings, bookings, invoices, invoice_payments, calls, fb_ad_spend, google_ad_spend, whatsapp_messages, whatsapp_campaigns, webinars, team, …), ai_data_schema(), ai_data_query(); ai_chats (own chats, soft delete).',
      'crm_daily_reports(tenant, day) and the workflow step crm_report: yesterday’s leads / follow-ups / calls / meetings / categories, the last 15 days with closings (studio funnels: bookings and paid) and the ads action plan.',
    ],
    improved: [
      'Indexes for India-time days of calls / leads / follow-ups and the phone10 of calls; calls join leads on phone10.',
    ],
  },
  {
    version: '1.36',
    date: '2026-12-28',
    title: 'Webinars without registration for course students; DB load fixes',
    new: [
      'webinar_bulk_tick: a webinar with registration off and audience courses sends its bulk reminders to the students of those courses too; webinar_audience_tick registers course students on Zoom only when the webinar needs registration.',
    ],
    fixed: [
      'webinar_auto_regs gets its own id (request_id keeps the pg_net request): no more “duplicate key webinar_auto_regs_pkey” every minute in webinar-csv-people after pg_net’s ids started again.',
      'reports-refresh runs every 15 minutes instead of 5.',
      'Interakt send: a link button’s variable value is sent (buttonValues by button position).',
      '“Send as bulk”: a Bulk WhatsApp step right after the trigger goes as campaigns whatever its variables — the lead’s fields, the webinar date’s values and the lead’s own joining link are filled for each person (workflow-runner fills them, then the campaign goes at its time). Only a step after other steps (e.g. Generate link) needs per-person runs. New wa_campaign_set_params, private.bulk_needs_runs(nodes, edges); webinar_bulk_tick rewritten.',
      '“Send as bulk” webinar reminders no longer drop anyone: a message goes as a campaign only when a campaign can carry it (variables only name / first name / phone); per-person runs are made again and send the other messages, and any message to someone who wasn’t in its campaign (e.g. registered after it went). workflow-runner, webinar_bulk_tick and start_webinar_workflows changed; runs stopped earlier are left as they are.',
    ],
  },
  {
    version: '1.35',
    date: '2026-12-26',
    title: 'Interakt templates: variable link buttons',
    fixed: [
      'whatsapp-templates (Interakt create): a URL button ending in a variable is sent as {{1}} with an example link, and its sample goes in button_text (a string); a call button’s number gets its country code (+91 for 10 digits). Interakt’s error details are now shown with its message.',
    ],
  },
  {
    version: '1.34',
    date: '2026-12-26',
    title: 'ONO 1.13: fact check, Public Brands, Claude in AI order',
    new: [
      'ono-api: fact check of reports and texts (ono.ol_checks), brand reels kept per creator (oi_creators.brand_posts), Public Brands list for the CRM (access public_brands in ono_panel_me).',
      'ONO only: the workspace’s Claude key and the “listening” row of ai_routes are copied to ono.settings by triggers (private.ono_claude_sync, private.ono_ai_order_sync). ai_routes allows one more feature: listening.',
    ],
    improved: ['ono-api: new YouTube channels are read every 10 minutes; a report that could not be written is tried again every hour.'],
    fixed: ['ono-api: the YouTube limit message goes away once reading works again.'],
  },
  {
    version: '1.33',
    date: '2026-12-26',
    title: 'Parikshit 0.77: Batches, leave requests, Lead Status & lead ownership, webinar types',
    new: [
      'webinars.audience_exclude_courses + webinar_audience_count_ex; webinar_audience_tick and zoom audience_now leave those buyers out.',
      'Leave requests on the calendar: private.leave_visible, calendar_leaves, hr_leave_edit.',
      'Batches: webinars.is_batch, tagmango_upload / _course_id / _mode / _section / _prefix; batch_tm_uploads + batch_tm_retry; tagmango cron batchRun (chapter upload pending TagMango Cloud); zoom action tm_link.',
      'Lead Status & ownership (workspace flag lead-claim): lead_statuses, leads.lead_status_id, lead_claim triggers on follow_ups / calls, lead_scope own → team with my_team_ids; leads_page_tagged gets p_statuses, p_webinars, p_wtypes.',
      'Webinar types: webinars.webinar_type_id, webinar_types.match_tags; Parikshit gets Parenting Webinar / Parenting Coach Webinar.',
    ],
    improved: [
      'webinar_move_lead: no longer needs the registration workflow on; without it the lead is put on the session (no Zoom / messages) and the reply says workflow: false.',
    ],
  },
  {
    version: '1.32',
    date: '2026-12-26',
    title: 'Copy saved keys; reports refresh in batches',
    new: [
      'System Connections (Zoom, Google, Meta): a Copy button beside each saved key copies its full value without showing it. BizDock admins only; every copy is logged (platform_secret_reads, admin_reveal_platform_secret).',
    ],
    fixed: [
      'Management reports refresh (reports-refresh) ran 5–10 minutes every 10 minutes and froze the database on 25 Dec. Now private.mgmt_report_refresh_batch runs every 5 minutes for about 60 seconds: changed reports first, then the oldest, each saved on its own; people lists only if opened in the last 2 days.',
    ],
  },
  {
    version: '1.31',
    date: '2026-12-25',
    title: 'Pride 1.11: template media, Red Alerts, daily ads report, webinar reminders to the whole list',
    new: [
      'Functions: daily-ads-report, wa-media-push, _shared/template_media (campaign / test / workflow sends add the template’s media); pride-erp leave_alerts.',
      'Database: workflow schedule trigger (every 5 min), owner_call_alerts, callyzer report split, erp_tag_people, webinar_trigger_info, template samples.',
    ],
    improved: [
      'Before-webinar workflows also start for every person of the webinar’s saved list (dates in the next 8 days).',
      'pride-erp and erp_tag_people: lists up to 100,000 (was 20,000).',
    ],
  },
  {
    version: '1.30',
    date: '2026-12-24',
    title: 'Pride 1.10: AI Automation bookings are deals',
    improved: [
      'Pride: AI Automation (Editing) bookings are deals — the form without date, purpose, time, studio and status; Bookings is called Deals when AI Automation is picked.',
    ],
  },
  {
    version: '1.29',
    date: '2026-12-24',
    title: 'Amiett: Post Calendar',
    new: [
      'Table sm_posts (posts planned per account and platform, with status; read with social_posts view, changed with social_posts edit); the page switched on for Amiett (extra_pages /social-posts); the client’s Post Tracker sheet imported (1,899 posts, source = sheet).',
      'Amiett app (0.98): Post Calendar.',
    ],
  },
  {
    version: '1.28',
    date: '2026-12-24',
    title: 'Amiett: tasks by team',
    improved: ['Amiett app (0.97): Tasks show a lead’s own teams and the teams under them (Admin / HR too); only an Owner sees an Owner. No database change.'],
  },
  {
    version: '1.27',
    date: '2026-12-24',
    title: 'Video Editing: times, yearly target, old points',
    new: [
      've_videos: assigned_at, deadline_at, submitted_at (the date columns follow them, India time; the submitted time is stamped when it’s submitted). ve_targets: yearly (Amiett 1200).',
      'Table ve_past_points: monthly totals from before the module (Amiett: the editors’ sheet, Jan–Nov 2026, 13 people, 5 of them left); read by the team’s leads, the Owner and Admin / HR, or by the editor for their own.',
      'Amiett app (0.96): month view, old points, Login / Logout, leads see the teams under them.',
    ],
  },
  {
    version: '1.26',
    date: '2026-12-24',
    title: 'OnO Creators: creator site server and Listening with a PIN',
    new: [
      'Function ono-api and schema ono: the server and data of OnO Creators’ public site and its CRM pages.',
      'ono-api /oi-social: Listening for the site’s /ono-social page, opened with a PIN (kept only as a salted hash), only for reading; table ono.social_tries stops guessing.',
      'OnO app (1.12): the Listening page with a PIN.',
    ],
  },
  {
    version: '1.25',
    date: '2026-12-24',
    title: 'Video Editing: editors from the team',
    new: [
      'Function ve_sync_editors: the Video Editing team’s members (not its leads) are its editors; anyone who leaves the team becomes inactive (kept, not deleted). Run on each page load and before the daily reminders. Leads, the Owner and support can edit points rows in place.',
      'Amiett app (0.95): simpler Video Editing pages.',
    ],
  },
  {
    version: '1.24',
    date: '2026-12-24',
    title: 'Amiett: Video Editing module',
    new: [
      'Tables ve_settings, ve_editors, ve_types, ve_slabs (point tables by version), ve_targets, ve_videos, ve_changes (correction history) and notifications (the bell); functions ve_people, ve_videos_list, ve_offdays, ve_history, ve_points; cron ve-reminders (19:00 India: week on Saturday, 1st–15th on the 16th, month on its last day, only after the team started). Access enforced in the database: Video Editing leads, Owner, Admin / HR see all; editors only their own.',
      'Amiett app (0.94): the Video Editing pages, and the Owner changes from Parikshit 0.72.',
    ],
  },
  {
    version: '1.23',
    date: '2026-12-24',
    title: 'Creators and brand deals (OnO Creators)',
    new: [
      'Tables creators, brand_deals, brand_deal_creators and brand_deal_payments: a brand deal is an order of a Brand Deals business plus its brand, agency, creators and payment entries.',
      'brand_deal_save, brand_deal_payment_add / decide / delete: approving a payment entry makes the invoice if there is none and records the payment on it.',
      'creator_deal_rows and creators_notify_sales; a cron on the 12th of each month tells the team which creators have no deal that month.',
    ],
  },
  {
    version: '1.22',
    date: '2026-12-24',
    title: 'Razorpay payments page function (no more timeouts)',
    new: [
      'razorpay_payments_page(tenant, from, to, offset, limit): payments with their lead name, access checked once (Payments view or Funnels view), up to 1,000 a page. The apps’ History logs, Funnel → Payments and Funnel Ads report read through it, so they no longer time out on large accounts.',
    ],
  },
  {
    version: '1.21',
    date: '2026-12-24',
    title: 'Razorpay: one run per account, and a new account starts at once',
    improved: [
      'Razorpay cron: one call per account, side by side (razorpay_kick_account), so each account gets a whole run for its new payments and its older history: at least a year of history within the hour of connecting.',
      'Connecting a Razorpay account (test action) starts its sync at once.',
    ],
  },
  {
    version: '1.20',
    date: '2026-12-24',
    title: 'Razorpay history import no longer times out in big workspaces',
    fixed: [
      'Razorpay: matching a payment to its lead uses the phone index and a new email index; in a workspace with ~1 lakh leads a batch of 100 timed out, so the history import stopped.',
    ],
  },
  {
    version: '1.19',
    date: '2026-12-24',
    title: 'Razorpay: the full payment history comes in, not only the last 90 days',
    improved: [
      'Razorpay sync: after the new payments, each run imports the account’s older payments, 100 at a time, back to its first payment, then stops for that account (config history_to / history_skip / history_done). Old payments are saved only (no auto-capture); ones already saved are updated, not duplicated. Every workspace with Razorpay connected.',
    ],
  },
  {
    version: '1.18',
    date: '2026-12-23',
    title: 'wa_chats: no more statement timeout',
    fixed: [
      'wa_chats (WhatsApp logs → Chats, Live chat count) timed out on big workspaces: the last message is read for the shown page only, and a member’s visible numbers are worked out once and hash-matched. Same result, 5–12× faster.',
    ],
  },
  {
    version: '1.17',
    date: '2026-12-23',
    title: 'New client: OnO Creators; default password for new clients',
    new: [
      'New client OnO Creators (Akhil): workspace, theme and its own app at /ono-crm/.',
      'Every new client starts with the standard default password for new logins (it can be changed per client). Existing clients are unchanged.',
    ],
  },
  {
    version: '1.16',
    date: '2026-12-23',
    title: 'Webinars for every team member (Pride, Amiett, Parikshit)',
    new: [
      'Workspace flag webinars-all (Pride, Amiett, Parikshit): private.has_permission gives every active member the webinars permission (view / add / edit; view-only accounts stay view-only).',
    ],
  },
  {
    version: '1.15',
    date: '2026-12-23',
    title: 'Owners: several per workspace; only Owners and support edit them',
    improved: [
      'guard_member_level: an Owner can add an Owner, make someone Owner and edit an Owner while the role stays Owner (before only support could, so an Owner couldn’t fix their own details); only support takes the Owner role away; everyone else is refused as before. All workspaces.',
      'Parikshit app (0.72): the Owner card’s “+ Owner”, no Teams section for Owners, Owner rows editable only by Owners and support.',
    ],
  },
  {
    version: '1.14',
    date: '2026-12-23',
    title: 'Parikshit: pages open on crm.joinpj.com',
    fixed: [
      'Parikshit app (0.71): the app’s folder follows the address it’s opened on (APP_BASE, as in Amiett), so crm.joinpj.com opens its pages.',
    ],
  },
  {
    version: '1.13',
    date: '2026-12-23',
    title: 'Parikshit: own domain crm.joinpj.com',
    fixed: [
      'Parikshit app (0.70): .htaccess serves the /happy-os/ files from the folder on the own domain (crm.joinpj.com), as Amiett’s does.',
    ],
  },
  {
    version: '1.12',
    date: '2026-12-23',
    title: 'Pride: Leads Webinars board removed',
    removed: [
      'Pride app: the Leads → Webinars board view (Parikshit keeps it).',
    ],
  },
  {
    version: '1.11',
    date: '2026-12-23',
    title: 'Amiett: recurring dates as chips',
    fixed: [
      'Amiett app: the recurring schedule’s dates (sched-dates) show as chips, as in Pride and Parikshit.',
    ],
  },
  {
    version: '1.10',
    date: '2026-12-23',
    title: 'Webinars: lead owner without a funnel',
    new: [
      'webinars.assign_cursor and trigger webinar_registrations_owner (private.webinar_reg_owner): a webinar with no funnel gives its registered leads that have no owner the lead owner from wf_config (assign_mode, assign_members; one person / round robin among active members).',
    ],
  },
  {
    version: '1.09',
    date: '2026-12-23',
    title: 'Webinars: Workflow config, recording link, WhatsApp group / channel',
    new: [
      'workflow-runner: Get recording link step (wait_recording) → {{webinar_recording_link}}: the webinar date’s recording as a watch link (recording_share_links, video only, never expiring), waiting up to 6 hours after the end.',
      'webinars.wf_config (Workflow config) and reg_add_leads; webinar-lead-tags (Pride, Amiett, Parikshit): a lead registered for a webinar is tagged with its name.',
      'webinars.wa_kind (group / channel) and wa_link: one WhatsApp link for a channel, or a group when the same people are on every date; group links may be channels too.',
    ],
    fixed: [
      'zoom_account_busy leaves out cancelled dates and deleted webinars.',
    ],
  },
  {
    version: '1.08',
    date: '2026-12-22',
    title: 'Pride 1.02: side menu in sections',
    improved: [
      'Pride: side menu in sections (Overview, Leads, Studio, Billing, Growth, Utility, Team, Settings) with a new look for the selected page; Access Control follows the same sections.',
    ],
  },
  {
    version: '1.07',
    date: '2026-12-22',
    title: 'Pride ERP: webinar participants from several lists, branches and reports',
    improved: [
      'pride-erp audience (Webinar → Participants → Pride Student): the Enquiry and / or Student lists together, filtered by courses and branches, or the people of some workflow reports; each person once (by email / phone). Read-only, as before.',
    ],
  },
  {
    version: '1.06',
    date: '2026-12-22',
    title: 'Webinars: Need registration?',
    new: [
      'webinars.needs_registration (default yes). No: a plain Zoom meeting (separate dates and recurring), webinar_reg_event gives no date (nobody registered), no Zoom-form registrant pulls (event_regs_due) and no attendance / Q&A pulls (zoom_due); changing it re-syncs the coming dates.',
    ],
    improved: [
      'Pride and Parikshit Sir: zoom-reg-leads (registrations on a date’s Zoom form become leads), as Amiett.',
      'workflow-runner: Register for webinar says when the webinar has no registration.',
    ],
  },
  {
    version: '1.05',
    date: '2026-12-22',
    title: 'Webinars: who joins each date, instant registration',
    new: [
      'webinars.reg_mode (each / day1 / carry) with webinar_reg_event, webinar_day1_due and the zoom function’s day1_copy: registrants put on the later dates in one Zoom call per meeting (Zoom allows 3 registrations a day per person per meeting).',
    ],
    improved: [
      'zoom function audience_now: on saving a webinar its uploaded list / course students are registered straight away; the every-minute jobs leave a just-saved webinar alone for 3 minutes.',
      'A new registration starts the copy to the later dates at once (trigger, at most every 10 s), claimed so no one is registered twice.',
      'workflow-runner: Register for webinar follows reg_mode (Day 1 only, closed after Day 1).',
      'Pride: the webinar-recurring flag.',
    ],
  },
  {
    version: '1.04',
    date: '2026-12-22',
    title: 'Parikshit: Zoom webhook in the Add form and the prompt',
    improved: [
      'Parikshit Sir: Connections → Zoom shows the webhook address before Connect (the connection id is made when the form opens), the Zoom prompt adds the webhook too, and the site gets api/zoom-webhook.php.',
    ],
  },
  {
    version: '1.03',
    date: '2026-12-22',
    title: 'Webinar registration counts leave out moved registrations',
    improved: [
      'webinar_reg_counts: a registration moved to another session (Leads → Webinars board) counts on its new session only.',
    ],
  },
  {
    version: '1.02',
    date: '2026-12-22',
    title: 'Webinar registration counts worked out in the database',
    new: [
      'webinar_reg_counts(p_tenant): registrations per webinar date, access checked once per date; used by the calendar\'s "X registered" (Amiett 0.86).',
    ],
  },
  {
    version: '1.01',
    date: '2026-12-22',
    title: 'Amiett: simpler webinar form',
    removed: [
      'Amiett app (0.85): the Business field, the "Webinar" / "WhatsApp group link" / "Lead categories" headings and the Host note removed from the webinar form.',
    ],
  },
  {
    version: '1.00',
    date: '2026-12-22',
    title: 'Report lists ready sooner, and synced again when opened',
    improved: [
      'Reports (people behind a number): a list opened once is kept ready for 30 days (was 3), and the background refresh may spend 4 minutes a run on them (was 2), oldest first.',
      'mgmt_people_warm: opening one tab of a box gets its other tabs ready in the background (queue report_people_queue, cron reports-people-warm every minute).',
      'mgmt_people_synced (when a list was last worked out) and mgmt_people_resync (work it out again now), for "Last synced" and the sync on opening.',
    ],
  },
  {
    version: '0.99',
    date: '2026-12-22',
    title: 'Client apps say “Admin Drive”',
    improved: [
      'Pride and Dr. Amiett Kumar apps: the recording panel and Connections → Zoom now say “Admin Drive” instead of “BizDock Drive” (From Admin Drive, being saved to Admin Drive). The admin app keeps the name BizDock Drive.',
    ],
  },
  {
    version: '0.98',
    date: '2026-12-22',
    title: 'AI summary falls back to Claude when Gemini fails',
    fixed: [
      'Zoom recordings: when Gemini fails (for example its quota is used up), BizDock writes the AI Transcript and AI Summary with Claude from Zoom\'s own transcript, using the Claude key in Connections, and adds the lead note as before. Needs "Create audio transcript" on in the Zoom account.',
    ],
    improved: [
      'Dr. Amiett Kumar: Zoom recordings play from BizDock Drive (workspace flag rec-drive-player).',
    ],
  },
  {
    version: '0.97',
    date: '2026-12-22',
    title: 'Reports find courses by TagMango id, Inner Circle sheet export',
    fixed: [
      'Reports (Dr. Amiett Kumar): Method and Vision Board 2027 went empty, and Advanced NLP fell out of Advanced courses (into Other courses), when TagMango renamed those courses. They now go by the TagMango id: private.mgmt_group_courses keeps each id with its current name, updated by a trigger on a rename.',
    ],
    improved: [
      'Database: ic_sheet_export(tenant, year), the CRM\'s copy of the "Inner Circle - Payments Tracker" tab of a year in its columns (Payable, Old Due, Due Till Date, Renewal Amount, Paid Till Date, Pending, Bank / Amount / Date), to check the import against the sheet.',
    ],
  },
  {
    version: '0.96',
    date: '2026-12-22',
    title: 'Zoom recordings play from BizDock Drive',
    summary: 'Pride’s Zoom recordings play from BizDock Drive, and “Delete from Zoom after it is in Drive” waits until BizDock Drive has the whole recording.',
    new: [
      'Zoom recordings play from BizDock Drive (calendar, meetings and share links), or from Zoom while the Drive copy is still being saved; the recording shows where it plays from and has a Download link.',
      'AI Transcript / AI Summary can be written again for a Zoom recording even when BizDock keeps no copy of it.',
    ],
    improved: [
      'Delete from Zoom after it is in Drive: a recording goes to Zoom’s trash only once every file is copied and checked in BizDock Drive, the AI summary is done, and the client’s own Drive copy (if any) has finished.',
      'BizDock’s own storage copy of a recording is removed only for workspaces that play recordings from BizDock Drive (Pride).',
    ],
  },
  {
    version: '0.95',
    date: '2026-12-21',
    title: 'Leads list: every lead’s last comment and follow-ups',
    summary: 'On a workspace with many leads, some rows showed no last comment and 0 follow-ups / connected calls. Fixed.',
    fixed: [
      'Leads list: last comment, follow-ups done, connected calls and meeting now show for every lead. They were fetched in one request that stopped at 1,000 rows, so on a busy workspace the leads past that showed “—” and 0.',
    ],
  },
  {
    version: '0.94',
    date: '2026-12-21',
    title: 'Callyzer: Sync now reconnects',
    summary: 'A Callyzer account marked Error comes back with Sync now once Callyzer accepts its key again.',
    improved: [
      'Callyzer → Sync now tests the saved key of an account marked Error (e.g. after the Callyzer plan expired and was renewed): if Callyzer accepts it, the account is Connected again and its calls are pulled straight away; if not, Callyzer’s reason is shown.',
    ],
  },
  {
    version: '0.93',
    date: '2026-12-21',
    title: 'Webinars: one recurring Zoom meeting, move a lead between sessions, CSV participants; Callyzer calls fast',
    new: [
      'Zoom: webinar_series: a weekly webinar (workspaces with the webinar-recurring flag) as one recurring Zoom meeting, each date an occurrence (registration per occurrence, rescheduled / deleted dates follow, attendance per session); unregister cancels a registrant.',
      'webinar_move_lead / webinar_board: a lead moves between webinar sessions (old one taken off, registration workflow runs for the new one); leads_page_tagged board values no_webinar:<date> and webinar:<event>.',
      'Webinar audience from a CSV (webinar_audience_people), registered on the coming date.',
      'Workflow runner: Register for webinar registers on the run’s own date when it has one.',
    ],
    improved: [
      'Moved registrations: no reminders or after-webinar runs for the old session; left out of the per-date counts.',
      'callyzer_team_calls_of: lead match by the phone index, transcript check indexed (seconds → under a second).',
      'Tenant domains: one domain can serve several folders (pride.viralsakhiya.com/happy-os/).',
    ],
  },
  {
    version: '0.92',
    date: '2026-12-20',
    title: 'Bulk WhatsApp sends in bulk, and campaigns of different workspaces go side by side',
    improved: [
      'Bulk WhatsApp: HelloRix sends up to 500 numbers in one call and WATI up to 200 (sendTemplateMessages), each number with its own values; Interakt (no bulk API) sends 5 at a time. Before, every campaign went one number a second.',
      'Bulk WhatsApp: due campaigns of different workspaces are sent side by side (up to 4), so one big campaign no longer holds up the others.',
      'wa-campaign: a test send (action test) to a few numbers through the same path, writing nothing in any workspace.',
      'WhatsApp webhook: HelloRix delivered / read updates of a bulk send find each number by its reference. Interakt template looked up once per campaign, not per number.',
    ],
  },
  {
    version: '0.91',
    date: '2026-12-18',
    title: 'Callyzer: faster lead matching, past calls a week at a time',
    fixed: [
      'Database: callyzer_ingest finds the call’s lead through the phone index (leads_tenant_phone10); a big workspace timed out and no calls came in. Function only.',
      'callyzer: the past is pulled one week at a time (Callyzer refused deep pages of a 180-day window); an old long window restarts week by week, rows already saved kept.',
    ],
  },
  {
    version: '0.90',
    date: '2026-12-18',
    title: 'TagMango test runs, course name on course events, business access per person',
    improved: [
      'Workflows → Test run: for a TagMango workflow, TagMango course (filled from the trigger), Amount and Order ID, so {{tm_course}} and the others are filled in tests.',
      'TagMango course progress / completed events fill {{tm_course}} with the course name.',
      'Team Members: the businesses ticked for a person are kept (Dr. Amiett Kumar: Personal Branding is no longer tied to two teams, which put access back on every save).',
    ],
  },
  {
    version: '0.89',
    date: '2026-12-18',
    title: 'WhatsApp: switching accounts in workflows',
    summary: 'Changing the default WhatsApp account asks what existing workflows should do, and a workflow step can switch account without losing its messages.',
    new: [
      'System Connections → WhatsApp → picking another default asks first: keep existing workflows on the current account, or switch them to the new one (with the templates the new account doesn’t have, and any that won’t send).',
      'Workflow WhatsApp / Bulk WhatsApp steps keep their own account. Switching a step’s account keeps every message; each template is matched by name in the new account, with its values moved across ({{name}} → {{1}} in order).',
      'A new WhatsApp step saves the account that is the default at that moment.',
      'HelloRix: templates with a URL button get the button’s link value; a refused send says HelloRix’s reason. A template with a video / image / document header is marked on a HelloRix step.',
      'WATI template header files can be copied into BizDock’s own storage, so HelloRix can send the same video / image / PDF.',
    ],
  },
  {
    version: '0.88',
    date: '2026-12-18',
    title: 'System Connections: several accounts on every card',
    summary: 'TagMango, Callyzer, Gemini, Claude, AI Calling, FlexiFunnels and the other one-account cards can now hold more than one account, each with its own name.',
    new: [
      'Database: the one-account-per-service rule now leaves out tagmango, callyzer, gemini, claude, hellorix, flexifunnels, voice_call and perisclaw; two accounts of one service can’t share a name (integrations_account_name). No data changed.',
      'tagmango: Sync now and the 15-minute sync bring in every TagMango account; course / service edits and orders go to the main account (connected first).',
      'callyzer: connect another account (add_new, with its name) or change one account’s key (id); every account’s calls are pulled.',
      'AI (Gemini / Claude): with several keys of one AI, each key is tried in turn before the next level of the AI order.',
    ],
  },
  {
    version: '0.87',
    date: '2026-12-17',
    title: 'WhatsApp through HelloRix',
    summary: 'HelloRix can now be connected as a WhatsApp account, next to WATI and Interakt.',
    new: [
      'System Connections → WhatsApp → Connect → HelloRix: its API key and the Business API number to send from.',
      'HelloRix accounts list their templates (made and approved in HelloRix) and send them from Chats, Bulk campaigns, workflow steps and webinar messages.',
      'Sent, delivered, read and failed, and replies and button taps: the account’s Settings shows its webhook URL (…/webhook/?key=…) to add once in HelloRix → Settings → Webhooks.',
      'A HelloRix account sends approved templates only: no free-text replies, and New template points to HelloRix.',
    ],
    improved: [
      'System Connections → View accounts (Zoom, WhatsApp, Razorpay, Google Drive): the same buttons everywhere: Change key (outlined) and Disconnect; no on / off checkbox on Razorpay and Drive accounts.',
      'WhatsApp account settings: Default account (Yes / No), same as Zoom.',
      'System Connections cards (WhatsApp, Zoom, Razorpay, Google Drive, Facebook Ads, Google Ads): “N accounts connected”, then each account on its own line with a default tag (the first 4; the rest in View accounts).',
      'WhatsApp number: not asked when adding a WATI or HelloRix account (read from the provider after connecting); editable in Change key. Interakt: optional.',
    ],
  },
  {
    version: '0.86',
    date: '2026-12-17',
    title: 'WhatsApp: several accounts',
    summary: 'Connect as many WhatsApp numbers as you use (WATI or Interakt), pick a default, and choose the account in templates, chats, campaigns, workflows and webinar messages.',
    new: [
      'System Connections → WhatsApp → Connect: pick WATI or Interakt (HelloRix in progress), then enter its keys in the side panel. Add as many accounts as you use.',
      'WhatsApp → View accounts: each account’s number, provider, WATI balance (with Add balance), a default radio, pause, Settings and Disconnect (asks first). Each account has its own webhook URL on your own site (…/webhook/?key=…, same as every client); the old one keeps working.',
      'Account dropdown (searchable) in Templates (list and New template), Individual chat (filter, and each chat shows its number), Campaigns and History logs (filter), Bulk campaigns, workflow WhatsApp and Bulk WhatsApp steps, and the webinar cancel / reschedule message. The default account is picked first, so existing workflows and campaigns carry on as before.',
      'Replies and templates in a chat go from that chat’s account; on a lead’s page, a Send from dropdown picks the account.',
      'Owner dashboard alert: one line per WATI account below ₹500. The Live chat count is the total of all accounts.',
    ],
    removed: ['System Connections: the on / off checkbox at the top of the cards and in WhatsApp → View accounts.'],
  },
  {
    version: '0.85',
    date: '2026-12-17',
    title: 'Ad account popups: one layout, sections and recharge badges',
    summary: 'Facebook Ads accounts now look like Google Ads, each login opens and closes, and every Facebook ad account says whether it needs a recharge.',
    new: [
      'System Connections → Facebook Ads → View accounts: same layout as Google Ads, one group per Facebook login with Change key and Disconnect, one line per ad account (ID, type, funds, last numbers).',
      'Facebook Ads and Google Ads: each login is a section that opens and closes; its heading shows the counts.',
      'Each Facebook ad account shows Recharge needed (under ₹1,000 left), Balance OK, Card billing · no recharge, or Check in Ads Manager; the login heading and the Facebook Ads card show how many ticked accounts need a recharge.',
    ],
  },
  {
    version: '0.84',
    date: '2026-12-17',
    title: 'Drive folder sizes, admin Drive page and fixes',
    summary: 'Drive shows each folder’s full size (stored and kept up to date), BizDock’s own Drive can be browsed from the admin, and BizDock Drive no longer makes duplicate folders.',
    new: [
      'Drive: every folder’s full size is counted in the background and stored, so it shows straight away with “counted … ago”, and is counted again after an upload, move, rename or trash, or when it is over an hour old.',
      'Admin → Drive: browse BizDock Drive like a client’s Drive page (folders, upload, new folder, rename, star, move, trash and restore, download, sizes). Only BizDock’s owners can open it.',
      'Admin → System Connections → BizDock Drive: New folder when picking the folder.',
    ],
    improved: [
      'Sizes under 1 GB show in MB or KB.',
      'The reports refresh runs every 10 minutes and never twice at once, so the database no longer gets stuck.',
    ],
    fixed: ['BizDock Drive could make two folders with the same name when several copies ran at once; it now waits for the first, and the existing duplicates were merged.'],
  },
  {
    version: '0.83',
    date: '2026-12-16',
    title: 'BizDock Drive: every recording backed up to BizDock’s Google Drive',
    summary: 'Every client’s Zoom recordings, Callyzer call recordings and AI call recordings are copied into BizDock’s own Google Drive, one folder per client, by month.',
    new: [
      'Admin → System Connections → BizDock Drive: connect BizDock’s Google Drive, pick or create its folder, copy existing recordings too, and see how far the copying is per client.',
      'Folders: <folder> / <client> / Zoom, Callyzer Recording, AI Call Recording / <month>. Zoom keeps every file Zoom gives (all videos, each person’s audio, transcript, chat), plus BizDock’s AI transcript and summary.',
      'Remove BizDock’s copy (off by default): once a file is in BizDock Drive and its checksum matches, BizDock’s own meeting video (or video and audio) copy is removed to free space. Call recordings are always kept.',
    ],
    improved: ['Zoom recordings reach BizDock Drive first, then the client’s own Drive, and are deleted from Zoom only after both.'],
  },
  {
    version: '0.82',
    date: '2026-12-16',
    title: 'Meeting registrations, attendee details and CSV export',
    summary: 'Meetings with Zoom registration get a Registrations tab with each person’s own short joining link, the Attendees tab shows phone and answers, and both export to CSV.',
    new: [
      'Meetings with “Needs registration”: a Registrations tab first, listing who registered on Zoom’s form (Registered, Name with email · phone, a column per question). New ones come in every 5 minutes; Refresh reads Zoom now. They are only listed: no leads are created.',
      'Each registrant’s own Zoom joining link as a short link on our domain (…/pride/XXXXXX), with Copy in the Link column.',
      'Attendees tab: email · phone under the name and a column per registration question (matched by email), then Joined, Left and Minutes.',
      'Export CSV on both tabs (registrations with the joining link; attendees with joined, left and minutes), for people with Leads → Export CSV.',
      'The meeting panel is wider (760 px) when you open a meeting.',
      'System Connections → Zoom → Prompt & steps: the correct Zoom scope names for Q&A and polls.',
    ],
  },
  {
    version: '0.81',
    date: '2026-12-15',
    title: 'Meeting short links, faster app loading',
    summary: 'Give an online meeting its own short link that stops working once the meeting is over, and the app now loads each section only when it’s opened.',
    new: [
      'Meetings → Create short link: <app>/<name> opens the meeting’s Zoom (a repeating meeting: the session on now, else the next one; Zoom’s registration form first when it needs registration). Copy invite uses it.',
      'The short link stops working once the meeting is over (a repeating one: after its last session), and the name can then be used again. Names can’t clash with webinar links or with another meeting that isn’t over yet.',
      'The app is split by section: the first page opens faster and deploys upload smaller files (the main file went from 2.2 MB to about 230 KB).',
    ],
  },
  {
    version: '0.80',
    date: '2026-12-15',
    title: 'Short link in Zoom invites for single meetings',
    summary: 'Copy invite now gives the short BizDock link for single Zoom meetings too, not only recurring ones.',
    new: [
      'Copy invite, Save & copy invite and Start & copy invite use the short link (…/join/<meeting ID>) for a single Zoom meeting; it opens the meeting, or Zoom’s registration form when the meeting needs registration.',
      'The Zoom panel of a single meeting shows that Short link with Copy link.',
    ],
  },
  {
    version: '0.79',
    date: '2026-12-13',
    title: 'Drive: sort by any column, bookmarks bar',
    summary: 'Sort Drive by Name, Owner, Modified or Size across all pages, and keep your own bookmarks of Drive folders.',
    new: [
      'Drive: click Name, Owner, Modified (Opened / Trashed) or Size to sort; click again for the other way, a third time for Drive’s own order. It sorts every page, folders stay first, and it’s remembered in your browser.',
      'Drive → Bookmarks bar: Bookmark this folder saves a name and the Drive path (which Google Drive and folder). Click a bookmark to jump there; rename or remove it from the bookmark. Bookmarks are personal.',
    ],
  },
  {
    version: '0.78',
    date: '2026-12-13',
    title: 'Share recording: choose any tab',
    summary: 'A recording’s share link can now show any of its tabs: Attendees, Transcript, AI Transcript, AI Summary, Q&A, Chat and Notes, beside the video.',
    new: [
      'Share recording → Show on the page: Video, Attendees, Transcript, AI Transcript, AI Summary, Q&A, Chat and Notes. Attendees, Q&A and Chat are that recording’s session only; attendees’ emails are never shown.',
    ],
  },
  {
    version: '0.77',
    date: '2026-12-13',
    title: 'Zoom recordings: player on top, every session on its own, Zoom’s transcript',
    summary: 'Each Zoom recording shows its player first, then Attendees, Transcript, AI Transcript, AI Summary, Q&A, Chat and Notes for that session.',
    new: [
      'Meeting → Zoom: each recording has its own section: the player on top, then the tabs Attendees, Transcript, AI Transcript, AI Summary, Q&A, Chat and Notes. A meeting ended and started again (2 recordings) shows the section twice.',
      'Attendees, Q&A and chat per session: each recording shows who was in that session and what was said there.',
      'Transcript tab: Zoom’s own transcript (when Audio transcript is on in Zoom), beside the AI Transcript.',
    ],
    improved: [
      'Meetings made in BizDock with Zoom: every session’s recording comes in as soon as Zoom has it (not only the first one found), and the meeting’s time follows the recordings.',
    ],
  },
  {
    version: '0.76',
    date: '2026-12-13',
    title: 'Meeting turns Done when its Zoom recording comes in',
    summary: 'A meeting with a pasted Zoom link is marked Done by itself once its Zoom recording is found.',
    improved: ['Meetings with a pasted Zoom link: when the Zoom recording is attached (by itself or with Check Zoom for recording), a Scheduled meeting becomes Done. No-show, Cancelled and Done stay as they are.'],
  },
  {
    version: '0.75',
    date: '2026-12-13',
    title: 'Zoom recordings for meetings with a pasted Zoom link',
    summary: 'Made the meeting in Zoom and pasted its link in BizDock? Its cloud recording now comes to that meeting by itself, or with Check Zoom for recording.',
    new: [
      'Meetings with a pasted Zoom link (Zoom: “No Zoom — paste a link”): when Zoom finishes the cloud recording, it is attached to that meeting (same meeting ID, closest to the meeting’s time), then copied, summarised, saved to Drive and deleted from Zoom like the others.',
      'Meeting → Recording: Check Zoom for recording, to look for it now on the Zoom accounts in System Connections.',
    ],
    improved: ['Cancelling or deleting a meeting with a pasted Zoom link never changes the meeting in Zoom.'],
  },
  {
    version: '0.74',
    date: '2026-12-11',
    title: 'WATI balance in System Connections, low-balance alert',
    summary: 'See your WhatsApp (WATI) credit balance with an Add balance button, and get an alert on the dashboard when it drops below ₹500.',
    new: [
      'System Connections → WhatsApp · WATI: the credit balance and free conversations left this month, with Refresh and Add balance (opens WATI, then Wallet → Buy Credits).',
      'Owner dashboard → Alerts: “WhatsApp (WATI) balance is low” when the balance is under ₹500. The balance is checked every 30 minutes.',
    ],
  },
  {
    version: '0.73',
    date: '2026-12-11',
    title: 'Recording share links with expiry, Zoom tabs for imported meetings',
    summary: 'Copy link now opens a share popup (how long the link works, what it shows, allow download), and imported Zoom recordings get Attendance, Q&A, Chat and Recording tabs.',
    new: [
      'Recording → Copy link opens “Share recording”: Link works for (All time, 1 hour, 1 day, 7 days, 30 days or a date and time you pick); after that the link shows “This link has expired”.',
      'Choose what the page shows: Video (ticked by default), AI Summary, Notes, Transcript. Allow download is off by default, so the player has no Download option.',
      'Each Create & copy link makes its own link, so different people can get different links. Links shared before this keep working as they did.',
      'Imported Zoom recordings (auto-import and manual import) now open with the same Zoom tabs as other Zoom meetings: Attendance, Q&A, Chat and Recording, with Refresh.',
    ],
  },
  {
    version: '0.72',
    date: '2026-12-11',
    title: 'New in follow-ups, PAN on invoices',
    summary: 'Pick New as the lead category when logging a call, and the seller’s PAN now prints under the GSTIN.',
    improved: [
      'Log a call / complete a follow-up: New is in the Lead category list, and the lead stays New after the call.',
      'Invoice print: the seller’s PAN under the GSTIN, on GST invoices too.',
    ],
  },
  {
    version: '0.71',
    date: '2026-12-11',
    title: 'Zoom: Manual import',
    summary: 'Import recordings of any Zoom meeting ID into a team member’s account, once, without adding it to Auto-import.',
    new: [
      'System Connections → Zoom → Settings → Manual import: enter the meeting ID and the team member, Find recordings (last 60 days on that Zoom account), tick and Import.',
      'Each imported recording becomes a Done meeting in that member’s calendar at the recording’s time, with video, transcript from the audio (checked by Claude), summary, title and Google Drive, like Auto-import.',
    ],
  },
  {
    version: '0.70',
    date: '2026-12-10',
    title: 'Zoom meetings show their real time',
    summary: 'A Zoom meeting now takes its start and end time from its recording, so the calendar shows when it really happened.',
    improved: [
      'When a meeting’s Zoom recording comes in, the meeting’s start and end become the recording’s (several parts: the first start to the last end), on the same day. Zoom itself isn’t changed.',
    ],
  },
  {
    version: '0.69',
    date: '2026-12-10',
    title: 'Zoom recordings: transcript from the audio, checked by Claude',
    summary: 'Every new Zoom recording’s transcript is now written from its audio by Gemini, then checked by Claude, which also writes the summary.',
    improved: [
      'Zoom recordings: Gemini writes the transcript from the audio (Zoom’s own transcript is no longer used), with speaker names from Zoom’s attendance.',
      'Claude then checks it: who each speaker is and the spelling of names, companies and products (what was said is never changed), and writes the summary. Without Claude, Gemini’s transcript and summary are kept.',
      'Write again redoes the transcript from the audio too, also for recordings that came with Zoom’s transcript.',
    ],
  },
  {
    version: '0.68',
    date: '2026-12-10',
    title: 'Zoom account settings: Webhook URL under the Secret Token',
    improved: ['Client apps: the Webhook URL box sits right under the Webhook Secret Token in a Zoom account’s settings (no admin or function change).'],
  },
  {
    version: '0.67',
    date: '2026-12-10',
    title: 'Zoom webhook: fixed start-up error; per-account Secret Token and address',
    fixed: [
      'zoom-webhook: a name used twice (account) stopped the function from starting (503 since 9 Dec, 5:41 pm), so no recording auto-imported; renamed (viaAccount). Already deployed on 10 Dec.',
    ],
    new: [
      'site-api/zoom-webhook.php: ?account=<connection> is passed on (that account’s own Zoom app, checked with its webhook_secret); else ?via=bizdock.',
    ],
  },
  {
    version: '0.66',
    date: '2026-12-09',
    title: 'Zoom: Import past recordings; webhook accepts each Zoom app’s signature',
    new: [
      'zoom: past_list / past_import — a watched meeting ID’s cloud recordings of the last 60 days on Zoom, imported like the webhook (zoom_import_recording).',
    ],
    fixed: [
      'zoom-webhook: calls through bizdock.in (?via=bizdock) are checked with BizDock’s Zoom app token; direct calls from a client’s own Zoom app with the ZOOM_WEBHOOK_SECRET edge function secret (or ?account=<connection> and its webhook_secret). Auto-import from accounts with their own app had been refused (401) since the BizDock app token was saved.',
      'site-api/zoom-webhook.php forwards with ?via=bizdock.',
    ],
  },
  {
    version: '0.65',
    date: '2026-12-09',
    title: 'CEO Report, lead touchpoints, studio visits, auto category, lead research',
    summary: 'A CEO Report with money, cost per sale and speed to lead; touchpoint boxes on the dashboard; studio visits booked from a follow-up; lead categories per funnel with an automatic downgrade you can switch on; and a Research tab on every lead.',
    new: [
      'Reports → CEO Report: Marketing ROI, cost per sale, speed to lead, money stuck now, and funnel-step boxes for Studio Rental, Podcast SMI and VSL - FSD (hover shows where each step comes from).',
      'Dashboard: Lead touchpoints (message, AI call, human call within 3 hours, connected calls, meeting) with breakdowns.',
      'Studio Rental: tick “Will visit the studio” when logging a call or follow-up to book a 15-minute Studio visit; shown on the calendar, as funnel steps (planned / done / no-show) and as a Studio Visit column on the Leads board.',
      'Masters → Follow-up outcomes → Lead categories: add, edit, hide or delete categories per funnel; they show in every category list, filter, count, chart and badge.',
      'Masters → Follow-up outcomes → Auto category: Hot → Warm → Cold → Not interested after the times you set, with Preview and an On / Off switch (confirm shows how many leads move).',
      'Lead page: Activity tab (every category change: who, why, when) and Research tab (business, professional and personal details with links), researched once in the background.',
      'Studio Schedule: delete a booking (confirm popup; “Delete bookings” permission).',
    ],
    improved: [
      'Leads list and Funnel → Leads: a City column.',
      'Funnel report: a lead counts as from ads by its page URL UTM / fbclid / gclid, ad campaign or UTM medium (Google Maps stays organic).',
    ],
  },
  {
    version: '0.64',
    date: '2026-12-09',
    title: 'Google Ads: several Google logins per workspace',
    new: [
      'Database: integrations_one_per_provider no longer limits google_ads (a workspace can connect several Google logins, like Google Drive).',
      'google-oauth: start takes integration_id for Google Ads too (Change accounts / Reconnect of that login); finish updates that login, else the one with the same Google email, else the keys connection when it is the only one, else adds a new login; unticked accounts stop only for that login.',
    ],
  },
  {
    version: '0.63',
    date: '2026-12-09',
    title: 'Drive: Zoom uploads in progress; small Zoom files upload reliably',
    new: [
      'google-drive (list): incoming — the folders BizDock is saving Zoom recordings into (and the folders above them), and the open folder’s files still on their way, with progress.',
    ],
    fixed: [
      'zoom (drive): files under 8 MB (e.g. Zoom’s AI Summary JSON, whose file_size differs from what Zoom sends) are read whole and uploaded with their real size — no more “Google Drive answered 400”.',
    ],
  },
  {
    version: '0.62',
    date: '2026-12-09',
    title: 'Zoom: delete a recording from Zoom once it is in Google Drive',
    new: [
      'Database: meeting_recordings.zoom_deleted_at / zoom_delete_error / zoom_delete_tries; zoom_delete_candidates (Zoom accounts with config.zoom_delete_after_drive, recordings saved to Drive after config.zoom_delete_since); drive_due counts them.',
      'zoom (drive): after the Drive upload, such recordings go to Zoom’s trash (needs the cloud_recording:delete scope; up to 5 tries).',
    ],
  },
  {
    version: '0.61',
    date: '2026-12-09',
    title: 'Zoom → Drive right after the AI; BizDock / Zoom inside the picked folder; Drive move and folder sizes',
    improved: [
      'Database: drive_candidates / drive_due — a recording goes to Drive 1 minute after its AI summary (was 20 minutes).',
      'zoom (drive): recordings go to <picked folder, else My Drive> / BizDock / Zoom / <meeting>; an existing folder is found whatever its capitals (“Bizdock” made by hand counts).',
    ],
    new: [
      'google-drive: move (drag and drop into another folder of the same Drive; needs Drive edit) and sizes (a folder’s size with everything inside, plus the folders and files straight inside it).',
    ],
  },
  {
    version: '0.60',
    date: '2026-12-08',
    title: 'Business and personal connections (My Google Drive); Drive Trash like Google’s',
    summary: 'A connection is now the business’s (System Connections, optionally limited to chosen members) or one team member’s own (My connections, private).',
    new: [
      'Admin → Clients → Connections: My Google Drive (personal) per client.',
      'Database: integrations.owner_member_id (personal, private: only that member reads / changes it — policies narrowed to business rows plus an own-row policy) and access_members (a business connection limited to members); integrations_list shows business ones only; my_connections, can_connect_personal; Zoom → Drive uses business Drives only.',
      'google-oauth: Connect my Google Drive (personal); google-drive: each member sees the business Drives they may use plus their own; Trash shows only items trashed themselves, newest first.',
    ],
  },
  {
    version: '0.59',
    date: '2026-12-08',
    title: 'Zoom recordings in Drive by meeting; one Google app card for Google Ads and Drive',
    summary: 'Recordings go into BizDock / Zoom / <meeting title · date, time> with Zoom’s file names; the admin card is now “Google app”.',
    improved: [
      'zoom (action drive): a folder per meeting named after the meeting in BizDock (waits ~20 minutes after the AI summary, so imported meetings carry their AI name), inside the Zoom account’s picked folder or BizDock / Zoom; Zoom’s file names (GMT…_Recording…), each participant’s audio, files already in the folder skipped.',
      'Database (functions only): drive_due / drive_candidates wait for the AI summary.',
      'Admin → System Connections → Google app (was Google Ads app): its keys serve Connect Google Ads and Connect Google Drive; Used for listed per Google service; setup steps include the Drive API and scope.',
    ],
  },
  {
    version: '0.58',
    date: '2026-12-08',
    title: 'Google Drive: connect several Drives, Drive page, Zoom recordings into Drive',
    summary: 'Clients connect their Google Drives with BizDock’s Google app (same keys as Google Ads), use them from the Drive page, and each Zoom account can save every recording into a picked Drive and folder.',
    new: [
      'Admin → Clients → Connections: Google Drive (switch it on per client).',
      'google-oauth: Connect Google Drive (scope …/auth/drive; several Drives per workspace, the same Google login renews its own); google-drive function: list / search / folders / upload (straight from the browser) / rename / star / trash and restore / download, per Drive (drive_id).',
      'zoom (action drive, every 2 minutes): recordings of Zoom accounts with a Drive picked (config.drive_id, drive_folder_id) → every file Zoom gives into <folder or BizDock / Zoom Recordings / account> / month / date · meeting; resumable uploads, BizDock’s own copy when Zoom no longer has it.',
      'Database (add-only): drive_copy_files, drive_folders, meeting_recordings drive_* columns, can_use_drive, drive_due / drive_candidates / drive_claim, cron drive-recordings; integrations accepts google_drive (several per workspace).',
    ],
  },
  {
    version: '0.57',
    date: '2026-12-08',
    title: 'Connect Google Ads in one click; removing a Zoom account',
    summary: 'BizDock now has its own Google app: its two keys are pasted once in the admin, and every client connects Google Ads with Google’s login and picks the ad accounts. Removing a Zoom account in a client’s CRM now works and says what happens to its meetings.',
    new: [
      'Admin → System Connections → Google Ads app: paste the Google Cloud OAuth Client ID and Client Secret once (Keys and Prompt & steps tabs, with the redirect URI to copy); see which clients have connected Google Ads and which need reconnecting. No developer token (Google ended them in September 2026; access follows the Cloud project’s level).',
      'google-oauth function and bizdock.in/api/google-oauth.php (forwarder, npm run deploy:api): Google’s login → the ad accounts the login sees, also under its manager accounts → the client ticks which to bring in.',
      'Database (add-only): google_oauth_states, google_oauth_tokens, google_ad_accounts.login_customer_id, google_oauth_result, admin_google_connections; platform_secrets accepts the Google app keys.',
    ],
    improved: [
      'google-ads reads connections made with Connect Google Ads (BizDock’s Google app + the client’s Google login), each ad account through its manager account when needed. Connections with keys work as before.',
      'Admin Zoom app card counts only the Zoom keys.',
    ],
  },
  {
    version: '0.56',
    date: '2026-12-07',
    title: 'Zoom app URLs on bizdock.in',
    summary: 'Zoom only accepts web addresses on a domain BizDock owns, so the Zoom app now calls bizdock.in/api, which passes each call on to BizDock unchanged.',
    new: [
      'bizdock.in/api/zoom-oauth.php (Connect with Zoom return) and bizdock.in/api/zoom-webhook.php (recordings, URL validation, app removed): forward to the zoom-oauth and zoom-webhook functions. Uploaded with npm run deploy:api (site-api/).',
    ],
    improved: [
      'Admin → System Connections → Zoom app shows the bizdock.in URLs to paste into Zoom (Redirect URL and Allow List; Event endpoint and Deauthorization endpoint).',
      'zoom-oauth uses https://bizdock.in/api/zoom-oauth.php as its redirect URL. Accounts already connected keep working.',
    ],
  },
  {
    version: '0.55',
    date: '2026-12-07',
    title: 'BizDock’s Zoom app: one-click Connect with Zoom for every client',
    summary: 'BizDock now has its own Zoom app. Its keys are pasted once in the admin, and every client connects Zoom from System Connections with one click (Zoom’s login → Allow).',
    new: [
      'Admin → System Connections → Zoom app: paste the app’s Client ID, Client Secret and Secret Token once (Keys and Prompt & steps tabs, with the two URLs to copy into Zoom); see which clients have connected Zoom and which need reconnecting.',
      'Removing BizDock from a Zoom account (Zoom → Manage → Added Apps → Remove) now disconnects it in BizDock straight away: its Zoom login is deleted and the account shows Reconnect.',
    ],
    improved: ['Zoom keys are read from the admin first, else from the server settings, so nothing changes for accounts already connected.'],
  },
  {
    version: '0.54',
    date: '2026-12-07',
    title: 'Instant meeting, copy invite on save, Zoom account clashes',
    summary: 'Start a Zoom meeting in two clicks; new meetings wait until Zoom has made them and can copy the invite straight away; the Zoom account shows if it already has a meeting at that time.',
    new: [
      'My Calendar → Instant meeting: pick Lead or Team, the lead (or team members) and the Zoom account; it starts in 2 minutes for 1 hour.',
      'Save & copy invite (Schedule) and Start & copy invite (Instant meeting): the Zoom invitation is copied once the meeting is made.',
      'Under the Zoom account: a note when that account already has a meeting at the picked time (you can still create it).',
    ],
    improved: [
      'A new Zoom meeting’s panel stays open until it’s made on Zoom (or shows Zoom’s error).',
      'Calendar List view shows the whole month, past days too; no phone numbers in it.',
      'A meeting marked No-show by itself goes back to Done when Zoom’s attendance later shows someone joined (e.g. it started late).',
    ],
    removed: ['Schedule meeting: the note under the Zoom account about creating on save.'],
  },
  {
    version: '0.53',
    date: '2026-12-06',
    title: 'BizDock admin: Email and System Connections',
    summary: 'The BizDock admin (admin.bizdock.in) gets its own Email — support@ / tech@ and other mailboxes read, answered and sent from the admin, laid out like Gmail — and a System Connections page to connect them. The admin now has the Pride look.',
    new: [
      'Admin → System Connections → Email: add as many mailboxes as you like (cPanel / own domain, Gmail / Google Workspace, Zoho, Yahoo or other); the service is picked from the email and fills in its servers; Keys and Prompt & steps tabs; check now, pause, settings, remove.',
      'Admin → Email: Inbox, Unread, Sent and Scheduled with the mailbox dropdown, search, rows per page; new mail every 2 minutes; unread count in the menu.',
      'Open an email: the whole conversation, “to Name ▾” with from / to / cc / date / subject, attachments, Reply, Reply all and Forward.',
      'New Message window (bottom right, minimise / full screen): To / Cc / Bcc suggest people already in the mail, formatting (size, bold, colour, lists, align, quote), links, emoji, photos in the email, Drive links, attachments with a progress bar, signature on / off, plain text mode.',
      'Schedule send: tomorrow morning / afternoon, Monday morning or any date and time (India time); Scheduled tab to see and cancel them.',
    ],
    improved: [
      'Admin: same look as Pride (Soft Indigo colours, Plus Jakarta Sans headings), full-width pages.',
      'Admin lists: 20 rows a page with a Rows dropdown.',
      'Admin deploys with npm run deploy to admin.bizdock.in.',
    ],
  },
  {
    version: '0.52',
    date: '2026-12-05',
    title: 'WhatsApp live chat',
    summary: 'Reply freely on WhatsApp while a chat is open (they wrote in the last 24 hours), see live chats at a glance, and see how many wait for your reply in the menu.',
    new: [
      'Individual chat: while the person wrote in the last 24 hours, type a message (with emojis) and send it; Enter sends, Shift+Enter starts a new line; “Chat open · time left” under the bar. After 24 hours, pick a template to send.',
      'Individual chat: All / Live chat filter with counts, and a green Live tag on live chats.',
      'Side menu: a red count on WhatsApp → Individual chat for live chats waiting for your reply.',
    ],
    improved: [
      'Sending a template opens in the right-side panel: the preview first, then the fields, Send at the bottom.',
      'Campaign details list every recipient, not just the first 1,000.',
    ],
    removed: ['Lead → Follow-ups → WhatsApp: the Send WhatsApp button (the chat below has reply and templates).'],
  },
  {
    version: '0.51',
    date: '2026-12-04',
    title: 'HR & Payroll, done meetings at a glance, registration fields',
    summary: 'A new HR & Payroll menu (holidays, leave requests, monthly summary, salary with pay slips, staff details, HR settings); done meetings open short with the recording first; Zoom registration can use Zoom’s own fields.',
    new: [
      'HR & Payroll (Owner and Tech Support only): Holidays, Leave requests with approve / reject, Monthly summary, Salary (worked out from attendance and leave; edit, recalculate, mark paid, print the pay slip), Staff details (employee ID, basic salary, UAN / PF, bank) and HR settings (timings, late-mark rule, extra-day pay, paid leaves, per-day salary, pay slip details).',
      'Registration questions: First name, Last name and Email are always asked; pick Zoom’s own fields (Phone, City, Organization …), the ready-made Branch question, or Other for your own.',
      'Imported Zoom recordings get a title like “Client - purpose” from their AI summary and transcript.',
    ],
    improved: [
      'A done meeting opens short: who, when, the link and Edit details on top, then its comment and recording.',
      'Join shows only on meetings not held yet.',
      'Attendance: Extra days and Holidays cards; holidays and approved leave from HR & Payroll count in it.',
    ],
  },
  {
    version: '0.50',
    date: '2026-12-03',
    title: 'Auto-import Zoom recordings by meeting ID',
    summary: 'A Zoom account can list meeting IDs (like someone’s personal meeting) — every cloud recording of them lands in that team member’s account as its own Done meeting, with video, AI summary and transcript.',
    new: [
      'System Connections → Zoom account → Settings → Auto-import recordings: add a Zoom meeting ID and a team member (as many as you like). Each recording of that meeting arrives about 30 minutes after it ends (Zoom webhook “All Recordings have completed”).',
    ],
    improved: [
      'Meetings made from imported recordings show just the Recording section and never create or change anything in Zoom.',
      'Zoom keys setup prompt: also asks for the past sessions and user recordings scopes.',
      'Recordings up to 5 GB are copied with their video (long meetings no longer fall back to audio only).',
    ],
  },
  {
    version: '0.49',
    date: '2026-12-02',
    title: 'Parallel workflow branches, free-slots API',
    summary: 'A workflow step can lead to several steps at once — each line becomes its own branch for the lead; and a public API gives Harsh’s free meeting slots.',
    new: [
      'Workflows: an exit can have several lines out — the steps after it run at the same time, each as its own branch (its own run in Runs, “Branch: goes on to …”). Works after any step, Switch / Yes-No path and AI call result. Branches that meet at the same step run it once.',
      'Free meeting slots API (pride.viralsakhiya.com/pride/api/slots.php, with an API key): Harsh’s free 1-hour slots for the next 3 working days (Mon–Fri 10–7, Sat 10–2), leaving out his meetings and booked calls.',
    ],
    improved: [
      'Workflow → Runs: a lead’s branches show in its run’s row, each starting right under where it branched off (Trigger → Bulk WhatsApp → AI call, ↳ WhatsApp); opening the run shows each branch’s own log (Branch 1, Branch 2 …).',
    ],
  },
  {
    version: '0.48',
    date: '2026-12-01',
    title: 'Team meetings for all, delete a recurring meeting',
    summary: 'My Calendar → All team members shows everyone’s team meetings; deleting a recurring meeting asks: only this session, or all sessions not held yet.',
    new: [
      'Delete a recurring meeting: Only this session, or All sessions not held yet (as for webinars). Sessions already held stay, with their attendance and recordings.',
    ],
    improved: [
      'My Calendar → All team members: team (internal) meetings are seen by whoever may see others’ calendars (owner, or Meetings → View), not only by their members.',
      'Registration questions: every option of a Single choice question can be removed.',
    ],
  },
  {
    version: '0.47',
    date: '2026-12-01',
    title: 'Registration questions',
    summary: 'A meeting that needs registration can have its own questions on Zoom’s registration form.',
    new: [
      'Schedule meeting → Needs registration → Registration questions: add questions (Short text or Single choice with options), each Required or not. They go on the Zoom meeting’s registration form; Zoom still asks first name and email. Changing them later updates Zoom (a recurring meeting shares one form).',
    ],
  },
  {
    version: '0.46',
    date: '2026-12-01',
    title: 'Recurring meetings, Zoom registration, common join link',
    summary: 'A meeting can repeat every week on the weekdays you pick until an end date — one Zoom recurring meeting with one common link — and can ask people to register on Zoom first. The title is required, starting as “Meeting with <lead>”.',
    new: [
      'Schedule meeting → Happens: Once / Recurring. Recurring: every week on the picked weekdays, from the start date until the end date (up to 50 sessions). Each session is its own meeting in the calendar, all on one Zoom recurring meeting.',
      'A session of a recurring meeting: This session / This and following for Save, Cancel and Delete (as for webinars); Reschedule moves that session and its Zoom occurrence.',
      'Needs registration: Zoom shows its registration form first (for a recurring meeting, for the session people pick).',
      'Common link for a recurring meeting (…/join/<meeting-id>): opens the session that’s on now or the next one, or Zoom’s registration form. Copy link in the Zoom panel; Copy invite uses it and says “Every Saturday, 11:00 am – 11:30 am India, from … until …”.',
      'Attendance, recording, AI summary and the shareable recording link are per session of a recurring meeting.',
    ],
    improved: [
      'Meeting title: required for lead and team meetings, same placeholder and “Also the Zoom meeting’s name” hint; a lead meeting starts as “Meeting with <lead>” and follows the picked lead until you change it.',
    ],
  },
  {
    version: '0.45',
    date: '2026-12-01',
    title: 'Meeting title',
    summary: 'A meeting with a lead can have its own title, which is also the Zoom meeting’s name.',
    new: [
      'Schedule meeting: optional Title for a meeting with a lead (e.g. “Proposal walkthrough”). The Zoom meeting is named with it (else “Meeting with <lead>”); changing the title renames the Zoom meeting.',
    ],
  },
  {
    version: '0.44',
    date: '2026-11-30',
    title: 'Recording notes',
    summary: 'A recording has a Notes tab for typed pointers, shown on its shareable link too; Summary is now AI Summary.',
    new: [
      'Recording → Notes: type notes or pointers (one per line, “-” for bullets), Save notes, Edit notes later. Anyone who can see the meeting can write them.',
      'Shareable recording link: shows the Notes too (AI Summary / Notes / Transcript).',
    ],
    improved: [
      'Recording: Summary renamed AI Summary.',
      'Notes and AI summaries show their bullet dots / numbers (also on the shareable link); AI lines starting with “—” get the same dots.',
      'Recording transcript written by AI: speakers get names from Zoom’s attendance (instead of Speaker 1 / 2). Write again also rewrites an AI transcript; Zoom’s own transcript is kept.',
    ],
  },
  {
    version: '0.43',
    date: '2026-11-30',
    title: 'Zoom: recording status and automatic No-show',
    summary: 'The Recording tab says what Zoom answered at the last check (still processing, no cloud recording, ready) and when it looks again; a Zoom meeting nobody joined turns No-show by itself.',
    new: [
      'Zoom → Recording tab: Zoom’s answer at the last check — still processing / no cloud recording yet / ready, being copied — with the time checked and the next check.',
      'Meetings: a Zoom meeting nobody joined (no one but the host) turns No-show by itself once Zoom’s attendance is in (at the latest 2 hours after the end).',
    ],
    improved: [
      'While Zoom is still processing a recording, it is checked every 10 minutes (was 30).',
    ],
  },
  {
    version: '0.42',
    date: '2026-11-28',
    title: 'Owner dashboard, AI Insights, campaign tables with budgets, Hinglish call transcripts',
    summary: 'A new Dashboard shows everything at a glance — money, businesses, funnels, marketing, team, calls, alerts and AI Insights — with lists behind every number; funnel Facebook / Google Ads tabs show campaigns → ad sets → ads with status, daily budget and spend; funnel cards show today’s ads numbers; AI call conversations read in Hinglish.',
    new: [
      'Dashboard (for everyone for now): revenue, ad spend, expenses, profit and money due vs the period before; daily chart; Needs attention; Alerts; AI Insights; profit by business; funnels; leads by source; top campaigns (open one to see its ads); team and calls; what’s next. Click any number to see the list behind it.',
      'Dashboard → Alerts (every 5 minutes): connection errors, callers with no call for 3 hours, team members with follow-ups due and none logged, leads waiting over an hour for the first call, campaigns spending with no leads, WhatsApp failures, Zoom errors.',
      'Dashboard → AI Insights: profit / loss, return on ad spend, revenue and cost-per-lead trends, best and losing business, campaigns with no leads, cheapest and costliest campaigns, slow funnels, overdue follow-ups, connect rate — and, for one business, speed to the first call, show-up rate and collections.',
      'Dashboard with one business picked: its profit card, lead quality, speed to the first call, call outcomes, meetings, billing, studio bookings and orders. View details on a business opens it; All businesses goes back.',
      'Funnel → Facebook Ads / Google Ads: tags, one date range, then Campaigns (campaign → ad set / ad group → ad, with status, daily budget, spend for the dates and total spend), Ads (every ad with its spend) and Insights — each opens and closes.',
      'Funnels list: daily ad budget, spend and leads today, spend / leads / cost per lead for the last 30 days on each funnel card.',
      'AI call → Conversation: shown in Hinglish (Hindi in English letters), with a Hindi toggle. The call itself stays Hindi.',
    ],
    improved: [
      'Funnel ads report: Insights renamed AI Insights.',
      'Facebook and Google sync bring in campaign / ad set budgets.',
      'Pages use the full width of the window, also when zoomed out.',
      'Funnels list: each card appears whole — its lead counts and ads numbers load with it (no jump).',
    ],
  },
  {
    version: '0.41',
    date: '2026-11-28',
    title: 'Zoom meetings: join as host, auto Done, recordings you can share',
    summary: 'Zoom meetings join as the host, turn Done by themselves and can be cancelled (their Zoom meeting goes too); the Zoom section is tidier, transcripts read as a timed list and a recording has a link anyone can watch.',
    new: [
      'Zoom recording: a link anyone can watch (<app>/zoom/<meeting-id>) with Copy link — the video on the left, its Summary / Transcript on the right.',
      'Meetings: Cancel for every meeting (asks first) — it is marked Cancelled and its Zoom meeting is deleted.',
      'Settings & integrations → Zoom → Settings: the Host key (also for accounts connected with Zoom).',
    ],
    improved: [
      'Zoom: one Join — opens Zoom as the host (a fresh host link each time; the host key is shown if Zoom opens you as a guest). Copy link removed; no Join / Copy invite once it is over.',
      'A Zoom meeting turns Done by itself 5 minutes after it ends (no Done button for it); attendance, Q&A and the recording come in then too.',
      'Zoom section: Refresh (once fetched) and Add recording (once it ended), then Last fetched, then Attendance / Q&A / Chat / Recording tabs with their counts; none on a cancelled meeting.',
      'Recording transcript: a list — time · speaker · what was said.',
      'Refresh copies a recording’s video again when it was skipped (e.g. over the upload limit).',
    ],
    fixed: [
      'Zoom attendance and Q&A for accounts connected with Zoom (no report permission): read from the past meeting instead.',
    ],
  },
  {
    version: '0.40',
    date: '2026-11-27',
    title: 'Team Report by funnel, date-only follow-ups, simpler call logging, filters that stay',
    summary: 'Team Report splits follow-ups by funnel and credits whoever logged them; next follow-ups are picked by date only; Log a call / Log follow-up are simpler (Comments, no Purpose, meeting booking); list filters stay when you open a record and come back.',
    new: [
      'Reports → Team Report: a Funnel filter (the business’s funnels, plus No funnel) and a Members / Funnels switch — By funnel shows a card per funnel with each team member’s numbers and a total; every number opens its leads.',
      'Log follow-up: an outcome about a meeting books the meeting (the follow-up is marked done once it is saved).',
      'Masters → Follow-up outcomes: Comment required — Comments must be written for those outcomes (to start: Connected – interested, Call back later, Payment promised).',
    ],
    improved: [
      'Next follow-up: a date only (Tomorrow / +3 / +7 days) — due all that day, overdue from the next day; pending follow-ups moved to their date.',
      'The next follow-up goes to whoever logged the call (not the lead owner); pending ones set by a call moved to that caller.',
      'Team Report: follow-ups done count for the person who logged them; Not interested / Closed leads are left out of First call pending and No follow-up date.',
      'Log a call / Log follow-up: “Comments” (also the call history column); no Purpose anywhere; a past date can’t be picked.',
      'Lead call history: newest saved call first.',
      'Leads, Customers, Follow-ups, Meetings, Orders, Invoices, Payments, WhatsApp campaigns and Team Report keep their filters when you open a record and come back.',
      'New booking: the payment plan starts with one part (its amount follows the total); Without GST comes first and is the default; Bill to asks GST No. before Address.',
      'Studio bookings: just Confirmed → Completed (by itself once the booking ends) / Cancelled (only before it starts); Tentative is gone and past bookings are Completed.',
      'Log follow-up from the list: the call is recorded for whoever logged it.',
    ],
    fixed: [
      'Log follow-up: “Meeting fixed” outcome hidden (meetings are booked instead).',
    ],
  },
  {
    version: '0.39',
    date: '2026-11-27',
    title: 'Access checks once per request, sheet ad campaign',
    summary: 'Migrations 20261127100000_sheet_ad_campaign, 20261127110000_access_checks_once (both applied). No edge function changes.',
    new: [
      'is_platform_owner, is_member, my_member_id, has_permission, area_scope, lead_scope, can_access_business, can_access_sub and my_team_ids (my_team, can_see_lead use it) remember their answer for the rest of the transaction (private.memo_k: a transaction-local setting keyed by the user and the inputs, plus bz.gen — raised by memo_bump when tenant_members / member_businesses / roles / platform_owners change). Same rules; visible row counts checked identical for 3 users on 7 tables.',
      'funnel_sheets.ad_platform / ad_campaign_id; lead_ad_fill v3 (the sheet’s campaign → Campaign Name, Source Facebook / Google); sheet_campaign_link re-tags the sheet’s leads (bizdock.quiet: AI Insights left alone).',
      'Index calls_transcribe_todo for the call-transcribe job check.',
    ],
  },
  {
    version: '0.38',
    date: '2026-11-26',
    title: 'Lead ad info and Source from UTMs, wa_chat_list, funnel ad leads',
    summary: 'Migrations 20261126190000_wa_chat_list, 20261126200000_lead_ad_info, 20261126210000_funnel_ad_lead_counts, 20261126220000_lead_ad_fill_v2 (all applied). Edge function: lead-insight (deployed).',
    new: [
      'leads.ad_campaign / ad_adset / ad_name / fbclid / gclid / utm_source_pending; private.lead_ad_fill (names from utm_id / utm_term / h_ad_id looked up in meta / google campaigns, ad sets, ads; else utm_campaign / utm_term text / utm_medium unless generic / utm_content; sheet name for Google Sheet leads) and the Source from utm_source (private.source_for_code: list + source_aliases); trigger leads_ad_info; every lead filled.',
      'source_aliases + lead_source_resolve (service role): lead-insight asks the AI once per new utm_source code before the summary and gives every waiting lead the Source.',
      'wa_chat_list(p_tenant, p_from, p_to, p_q, p_offset, p_limit): one row per number (newest message, lead name, replies), access checked once.',
      'funnel_ad_lead_counts and funnel_ad_leads(p_funnel, p_from, p_to): the funnel’s leads with their ad, warm / not interested / closed (Funnels → view).',
    ],
  },
  {
    version: '0.37',
    date: '2026-11-26',
    title: 'Razorpay accounts, lead list extras v3, funnel campaign tags',
    summary: 'Migrations 20261126150000_razorpay_accounts, 20261126160000_lead_list_extras_v3, 20261126170000_funnel_campaign_tags, 20261126180000_funnel_campaign_counts (all applied). No edge function changes.',
    new: [
      'Razorpay: integrations_one_per_provider no longer covers razorpay; integrations_razorpay_name unique (tenant_id, lower(label)); razorpay_accounts(p_tenant) → id, label.',
      'lead_list_extras_v3(p_tenant, p_sub, p_funnel): scope and sub-businesses checked once, the leads collected first, notes / follow-ups / calls / meetings looked up with = any(...); lead_list_extras_v2 now calls it.',
      'funnels.meta_tags / google_tags; private.tag_hit; private.link_campaigns_by_tags(p_tenant) (on tags saved: trigger funnel_tags_link) and triggers meta_campaign_tag_link / google_campaign_tag_link (a campaign synced in or renamed joins the oldest funnel whose tag its name has, if not linked yet). Pride tags: VSL, Studio Visit, ₹30,000 Podcast Host.',
      'funnel_campaign_counts(p_funnel) → {meta, google}: linked campaigns that match a tag (Funnel tab counts).',
    ],
    fixed: [
      'lead_list_extras_v2 hit the statement timeout (about 13 s) under load.',
    ],
  },
  {
    version: '0.36',
    date: '2026-11-26',
    title: 'Paid Podcast board data, transcript speaker check, Claude without temperature',
    summary: 'Migrations 20261126120000_pod_board, 20261126130000_pod_board_details, 20261126140000_call_labels_checked, 20261126140100_transcript_sync_status_labels (all applied). Edge functions: call-transcribe, lead-insight, gemini, hellorix (_shared/ai.ts).',
    new: [
      'pod_board(p_tenant): per lead the caller can see — follow-up calls done, the last follow-up (date, result), meetings (booked / done / no-show, the next or latest: date, time, status), the podcast booking (date) and its money; access checked once.',
      'calls.labels_checked: call-transcribe runs Claude’s speaker check (fixLabels) after Gemini on every new transcript and Regenerate; call_transcript_claim relabel = every transcript not checked yet; transcript_sync_status counts them.',
    ],
    fixed: [
      'Claude requests sent temperature, which newer Claude models refuse (_shared/ai.ts fail-over and the transcript speaker check); a failed speaker check is now kept in calls.transcript_error.',
    ],
  },
  {
    version: '0.35',
    date: '2026-11-24',
    title: 'Lead AI summaries, AI order, lead / funnel page reads',
    summary: 'Migrations 20261124130000_lead_insights, 20261125100000_lead_pod_steps, 20261125110000_razorpay_auto_capture, 20261125120000_can_capture_payments, 20261125130000_funnel_report_permission, 140000_webhook_form_step, 150000_lead_page_reads, 160000_lead_ai_ready, 170000_ai_routes, 180000_integrations_keep_keys_definer, 190000_funnel_page_reads, 20261125140000_ai_call_transcript, 20261125150000_funnel_flow_detail, 20261125160000_list_follow_ups, 20261125170000_wati_events_queue, 20261125180000_callyzer_range_report, 20261126100000_funnel_sheets_v2, 20261126110000_sheet_lead_date (all applied). Edge functions: sheets-sync, lead-insight (new), gemini, hellorix (+ _shared/ai.ts), meta-preview, razorpay (auto-capture, capture action), workflow-runner, wati-webhook.',
    new: [
      'lead_insights (+ stale triggers on leads, follow-ups, calls, meetings, bookings, invoice payments, WhatsApp, notes), lead_insight_syncs, lead_insight_status / sync_set / claim, lead_glance(p_lead), cron lead-insight every minute → edge function lead-insight.',
      'ai_routes (per feature: levels, fail_on, enabled, prompt) and _shared/ai.ts: Level 1 → 2 → 3 fail-over, one monthly ₹ limit (Gemini + Claude prices); lead-insight, gemini (AI Insights) and hellorix (Write with AI) use it.',
      'funnel_webhooks.step (optin / vsl); lead_pod_steps(p_tenant): per lead VSL form / meetings (Leads → Funnel step filter).',
      'Read policies: a visible lead’s meetings, bookings (+ items, payments), invoices (+ payments), Razorpay payments; Funnels → view reads workflows (+ hooks, runs) and Razorpay payments.',
      'has_permission: Funnel Report → view also reads what Funnels → view reads (funnel_report module).',
      'AI call step (workflow-runner): paths received / updated (Received & lead updated: a second run once the transcript and AI Insights are done) / not_reached after N tries; retry_every (min) and tries; retries wait for the calling hours.',
      'ai_calls.transcript (saved when a call ends; hellorix action transcript) and lead_synced_at; lead-insight reads AI calls, writes asked_for, and has action lead (x-cron-secret).',
      'funnel_flow_detail(p_funnel, p_from, p_to, p_source): the ads and leads behind the Scorecard’s Marketing numbers.',
      'list_follow_ups(p_tenant, p_offset, p_limit): every follow-up with its lead, the access checked once per call.',
      'wati_events + cron wati-events: WATI status updates queued by wati-webhook and worked through every minute (action process); customer replies at once.',
      'callyzer_range_report(p_tenant, p_from, p_to): Callyzer Report over a date range.',
      'Sheets: sheet_ingest(p_sheet, p_rows, p_first, p_mode new|retry|recheck, p_row_nos): phone only, source Google Sheet, Lead date column (private.parse_sheet_date); skipped rows kept in sheet_skipped_rows; funnel_sheets.total_rows; no fixed Perisclaw columns (copied into field_map). sheets-sync actions retry, recheck.',
    ],
    fixed: [
      'integrations_keep_keys runs as owner: server-side updates of a connection’s config were refused (403) since 23 Nov.',
      'Follow-ups read through the table took ~7 s (a check per row) and stopped at 1,000 rows: list_follow_ups.',
      'A burst of ~700 WATI updates in a minute (each updating the same whatsapp_hooks row) jammed the API on 25 Nov: wati-webhook now queues them.',
      'meta-preview: an ad’s preview for anyone who can see the ad (Funnels → view), not only System Connections / funnel edit.',
    ],
  },
  {
    version: '0.34',
    date: '2026-11-24',
    title: 'Team Report range, invoice GST type',
    summary: 'Migrations 20261124110000_team_report_range, 20261124120000_invoice_set_kind (both applied). No edge function changes.',
    new: [
      'team_report_range(p_tenant, p_from, p_to), team_report_range_list(…, p_member, p_kind): Team Report over a date range.',
      'invoice_set_kind(p_invoice, p_kind, p_company, p_rate): change an invoice’s type / company / GST %; a new company gives its next number.',
    ],
  },
  {
    version: '0.33',
    date: '2026-11-23',
    title: 'Masked keys, Callyzer Report, Team Report',
    summary: 'Migrations 20261123110000_integration_keys_masked, 20261123110100_integration_keys_no_read (after deploy), 20261123190000_team_report, 20261123200000_reports_split. Edge functions integration-key (new), claude, gemini, hellorix, razorpay, google-ads, zoom.',
    new: [
      'integrations_list(p_tenant): connections with keys masked (private.mask_config); trigger integrations_keep_keys keeps a saved key when a masked value is saved back. The browser can no longer read integrations.config.',
      'Edge function integration-key: copy one saved key after the person’s password (System Connections access).',
      'callyzer_day_report(p_tenant, p_day), team_report(p_tenant, p_day), team_report_list(p_tenant, p_day, p_member, p_kind); callyzer_team_calls_of also returns transcribed. Permission team_report.view.',
    ],
    improved: ['claude, gemini, hellorix, razorpay, google-ads, zoom read connection keys on the server (ownRow) after checking the caller can open the connection.'],
  },
  {
    version: '0.32',
    date: '2026-11-23',
    title: 'Claude API, Sync transcripts',
    summary: 'Migrations 20261121203000_call_transcribe_hourly, 20261121204000_call_transcript_redo, 20261123093000_call_transcribe_stop, 20261123100000_claude_transcripts. Edge functions claude (new), call-transcribe, gemini, zoom.',
    new: [
      'integrations provider claude; Tenants → Other connections: Claude API. Edge function claude: models / test.',
      'transcript_syncs (a workspace’s Sync transcripts run); calls.transcript_redo; call_transcript_claim(p_limit, p_mode auto / write / relabel, p_tenant); transcript_sync_status(), transcript_sync_set(); cron call-transcribe every minute while a new call waits or a sync is on.',
      'call-transcribe: new calls (last 3 days) automatically; sync = Claude fixes old transcripts’ speaker labels (ai_usage feature call_relabel) + Gemini writes the missing ones; the prompt tells Gemini who is who (team member, lead, direction).',
    ],
    fixed: ['Gemini’s monthly ₹ limit counts only Gemini usage (gemini, zoom, call-transcribe).'],
  },
  {
    version: '0.31',
    date: '2026-11-21',
    title: 'Meeting recordings',
    summary: 'Migrations 20261121170000_meeting_recordings, 20261121190000_call_transcripts. Edge functions zoom, call-transcribe.',
    new: [
      'meeting_recordings (per meeting / webinar date: Zoom files, our copies video_path / audio_path, link_url, copy and AI status, transcript, summary; RLS like zoom_attendance; manual rows added / removed by members). Bucket meeting-recordings (private; read with meetings.view). meetings / events.rec_checked_at. recording_due(), recording_claim() (6-minute lease), private.kick_zoom_long; crons zoom-recordings-find (10 min) and zoom-recordings-work (every minute while something waits).',
      'calls: transcript_status / tries / error / at / lease; call_transcript_claim(); cron call-transcribe (every minute while some wait); callyzer_logs also returns transcript_status. Edge function call-transcribe: cron (5 at a time, ~45 s, Gemini inline audio, ai_usage feature call_transcript, monthly limit, stops on rate limit) and redo (Regenerate).',
      'Edge function zoom: rec_find (Zoom recording list → a row), rec_work (streams MP4 / M4A from Zoom into storage, Zoom VTT as transcript; then Gemini Files API → transcript + summary, ai_usage feature meeting_summary, monthly limit; a note on the lead), rec_ai (again, from the app); pull also looks for the recording.',
    ],
  },
  {
    version: '0.30',
    date: '2026-11-21',
    title: 'Workspace look, menu and words; course business; big workspaces',
    summary: 'Migrations 20261121123000 … 20261121173000 (sidebar style, branding, hidden / extra pages, labels, course refunds & expenses, course_dashboard, import_put, list_leads / list_leads_lite / list_purchases / lead_tag_field_names / lead_list_extras_v2, lead_stats).',
    new: [
      'tenants: sidebar_style (light / dark), hide_bizdock_branding, hidden_pages (menu pages turned off, with what is under them), extra_pages (opt-in pages, e.g. /enrolled-courses) and labels (words shown differently, e.g. {"Product": "Course"}).',
      'resolve_tenant_v2: resolve_tenant plus those settings; the client app uses it. resolve_tenant is unchanged, so older builds keep working.',
      'purchases: refund_amount, refund_reason, refunded_on. New table expenses (date, category, amount, business; module expenses).',
      'course_dashboard(tenant, business, from, to): the course dashboard in one call (access checked once).',
      'Big workspaces: list_leads, list_leads_lite, list_purchases (paged), lead_list_extras_v2, lead_stats and lead_tag_field_names apply the same access rules as the tables but check the caller once per call (the row-by-row checks timed out at 22,000 leads). The tables’ own policies are unchanged.',
      'import_put(token, kind, rows): one-time imports land in private.import_rows with a short-lived token.',
    ],
  },
  {
    version: '0.29',
    date: '2026-11-20',
    title: 'AI Insights',
    summary: 'Migration 20261120230000_ai_insights. Edge function gemini.',
    new: [
      'ai_insights_me(tenant): the caller’s member id when they have ai_insights.view.',
      'Edge function gemini: insights_status (allowed / connected) and insights (the screen text and list rows, already masked by the app → Gemini generateContent; tokens in ai_usage with feature insights; stops at config.monthly_limit using config.price_in / price_out, ₹ per 1M tokens).',
    ],
  },
  {
    version: '0.28',
    date: '2026-11-20',
    title: 'AI Calling (HelloRix)',
    summary: 'Migration 20261120210000_ai_calling. Edge functions hellorix (new) and workflow-runner.',
    new: [
      'ai_calls (calls with outcome, summary, collected answers, recording, duration, cost; RLS by ai_calls scope or a visible lead); integrations provider hellorix; Tenants → Other connections: AI Calling (HelloRix).',
      'Edge function hellorix: options / test, templates (HelloRix objectives) add / edit / delete, draft (Gemini), call, detail, sync; the signed HelloRix webhook; cron hellorix-sync every 5 minutes; run_call for workflows.',
      'workflow-runner: the ai_call step (places the call, waits; ai_calls_done wakes the run) with exits interested / callback / declined / not_reached.',
      'ai_calling_can(tenant, action); every role gets ai_calling.view from leads.add, ai_calls scope own.',
    ],
    fixed: ['hellorix finds the connection by updated_at (integrations has no created_at).'],
  },
  {
    version: '0.27',
    date: '2026-11-20',
    title: 'Podcast studios, menu permissions, webinar host = team member',
    summary: 'Migrations 20261120170000_podcast_studios, 20261120190000_my_calendar_access. Tenant app only otherwise (no edge function).',
    new: [
      'podcast_studios (one default per workspace, trigger keeps it single); bookings.studio_id (default studio on studio bookings); seeded Podcast Studio - Vakola for workspaces with a studio business.',
      'webinars.host_member_id (a team member).',
    ],
    improved: [
      'booking_before_save: studio check per studio; studio_busy returns studio_id / studio_name.',
      'Permissions calendar.view, booking_list.view, orders.view, webinars.edit added to every role (from bookings); presets open My Calendar; webinars / webinar_groups / webinar_reschedule / webinar_delete_date on webinars.edit.',
    ],
  },
  {
    version: '0.26',
    date: '2026-11-20',
    title: 'One level of businesses, Gemini AI',
    summary: 'Migrations 20261119210000_gemini, 20261120150000_flat_businesses. Edge function gemini.',
    new: [
      'Gemini AI: integrations provider gemini; ai_usage + ai_usage_month(tenant); Tenants → Other connections: Gemini AI. Edge function gemini: models (the typed or saved key’s text models, for the dropdown) and test (check the key, save the model).',
      'private.is_studio_biz(business, sub): Studio Rental / Paid Podcast by the sub-business’s type, else the business’s.',
    ],
    improved: [
      'Every sub-business became a business (same id) with its records (leads follow their funnel); parents with sub-businesses switched off (kept); member_businesses rows added per sub-business; sub_businesses switched off (kept).',
      'booking_before_save and studio_busy: the studio is shared by the workspace’s studio businesses (was: inside one business).',
      'next_invoice_no / invoice_create / assign_booking_invoice: numbers from a billing company only (the business’s company when none is picked); no per-business counter.',
    ],
  },
  {
    version: '0.25',
    date: '2026-11-19',
    title: 'Google Ads, invoice seller fallback',
    summary: 'Migrations 20261119160000_google_ads, 20261119180000_invoice_refresh_seller_company, 20261119200000_funnel_flow_source. Edge function google-ads.',
    new: [
      'Google Ads: google_ad_accounts, google_campaigns, google_ad_groups, google_ads, google_insights (per day at campaign / ad group / ad level), funnel_google_links; can_sync_google; pg_cron google-ads-pull every 3 hours (private.kick_google). integrations provider google_ads; Tenants → Other connections: Google Ads.',
      'Edge function google-ads: test (log in with the saved keys, find the ad accounts), sync, cron (structure every 3 hours, 90 days of history in 30-day steps, last 7 days again daily).',
    ],
    improved: ['funnel_flow_src(funnel, from, to, source): the funnel picture for fb / google / all (ads numbers and leads by UTM source); funnel_flow stays.', 'google-ads: sends the developer token only when saved; clearer Test Account access message.'],
    fixed: ['invoice_refresh_seller: an invoice without a billing company takes the (sub-)business’s company for its type.'],
  },
  {
    version: '0.24',
    date: '2026-11-19',
    title: 'Tenant app only',
    summary: 'No database or edge function changes: the funnel report columns and clickable stat cards are in the tenant app.',
  },
  {
    version: '0.23',
    date: '2026-11-18',
    title: 'Razorpay connection and payments',
    summary: 'Migrations 20261118200000_razorpay_payments, 20261118210000_integrations_razorpay, 20261118220000_funnel_payment_amount, 20261118230000_funnel_payment_descriptions. Edge functions razorpay, callyzer.',
    new: [
      'razorpay_payments (amount in ₹, status, method, payer phone / email, notes, refunds…), unique per tenant + payment id; read with Payments → view. private.razorpay_match_lead() matches a lead by phone (last 10 digits), else email.',
      'Edge function razorpay: test (on save), sync (Sync now, can_see_payments) and cron — pg_cron razorpay-sync every 5 minutes (private.kick_razorpay) while a Razorpay connection is on; first sync 90 days, then from the last sync (7 days back again).',
      'integrations: provider razorpay allowed; Tenants → Other connections: Razorpay.',
      'funnels.payment_descriptions (the funnel’s Razorpay products); funnels.payment_amount added first, no longer used.',
    ],
    fixed: [
      'Edge function callyzer: a 401 / 403 from Callyzer (seen around 7 AM with a good key) no longer sets status error at once — it records config.refused_since, keeps pulling every 5 minutes, and sets error only after an hour of refusals; a good pull clears it.',
    ],
  },
  {
    version: '0.22',
    date: '2026-11-18',
    title: 'Funnel list view, call category, New → Hot, Customers = Closed leads',
    summary: 'Migration 20261118180000_lead_new_to_hot.',
    new: [
      'private.lead_hot_on_contact(): after a follow-up is done (insert / update of status) or a meeting is added, a lead in New becomes Hot (with a lead activity); existing New leads with a done follow-up or a meeting were updated.',
    ],
    improved: [
      'booking_after_save no longer sets temperature = closed for Default / Brand Deals orders (a booking still moves the lead to the Won stage).',
      'Tenant app: Customers page = leads with temperature closed; FunnelAdsReport list view (meetings per lead: Booking / Showup); follow-up forms set the category and clear pending follow-ups for Not interested / Closed.',
    ],
  },
  {
    version: '0.21',
    date: '2026-11-18',
    title: 'Switch Else path, meeting agenda, invoice regenerate on print, Support in team',
    summary: 'Migrations 20261118130000_invoice_refresh_seller, 20261118140000_member_directory_support, 20261118150000_meetings_agenda; workflow-runner (Switch Else).',
    new: [
      'invoice_refresh_seller(p_invoice) RPC: seller = seller_of(billing company, business) again (bookings add / edit permission).',
      'meetings.agenda (text, optional).',
    ],
    improved: [
      'member_directory includes the Tech Support Team member (attendance_people still leaves it out).',
      'workflow-runner: a Switch case with else: true is skipped in the checks and taken when nothing matches.',
      'Git graph (both apps): branch tree (dev_* → deploy/pride → main → new client deploy branches) replaces the branch cards; __GIT_BRANCH__ (vite define, git branch at build / dev start) marks the Current branch; merged-history lines named after their branch.',
      'Dev server: /__git_branch gives the folder’s branch live, so the Git graph’s Current follows a git checkout without a restart.',
    ],
  },
  {
    version: '0.20',
    date: '2026-11-17',
    title: 'Callyzer team calls, call recordings storage, booking delete, deal steps, team meetings',
    summary: 'Migrations 20261117160000_booking_delete, 20261117170000_callyzer_team_calls, 20261117180000_callyzer_team_calls_of, 20261117190000_call_recordings_storage, 20261117200000_deal_steps, 20261117210000_deal_steps_master, 20261117220000_lead_delete_bookings, 20261117230000_meetings_team, 20261117240000_follow_up_server_time; edge functions recording-copy (new) and zoom (v20).',
    new: [
      'callyzer_team_calls (every Callyzer call, filled by callyzer_ingest), callyzer_team_report, callyzer_team_calls_of; 90-day re-pull.',
      'Bucket call-recordings (private, read by call_logs / settings), recording_path on callyzer_team_calls and calls, recording-copy edge function (cron every minute, 5 parallel, 5 tries); callyzer_logs returns recording_path.',
      'booking_delete RPC (bookings.delete permission): deletes its sole invoice, or takes it off a shared one first.',
      'bookings.deal_steps jsonb [{step_id, at, by}]; deal_steps master table (RLS: members read, masters.edit write), seeded with the English steps for every tenant.',
      'meetings: kind lead | team, title, members uuid[] (gin index; meeting_members_sync keeps assigned_to = members[1]), lead_id / business_id nullable (meetings_kind_fields check), status cancelled.',
      'meeting_busy RPC: members busy at a date and time (scheduled meetings and booking-calendar slots); member_busy uses members[].',
    ],
    improved: [
      'Git graph: edge function github (GITHUB_TOKEN secret, read-only; branches, 30 days of commits, tags, compare with deploy/pride and main, a commit\'s files; 1-minute cache), public.can_see_dev() (platform owner, or owner / support of a workspace); What\'s new → Git graph in both apps.',
      'GIT-FLOW.md: dev_harsh / dev_shyam → deploy/pride → deploy; main a copy of what\'s live.',
      'meetings RLS: read / update for its members and creator, or the Meetings view / edit permission for lead meetings; any member can insert; delete by the creator or meetings.delete.',
      'leads_delete_bookings BEFORE DELETE trigger: a lead\'s bookings go with it (sole invoices deleted, shared ones detached with bizdock.no_adjust).',
      'zoom: a team meeting\'s Zoom topic is its title; no lead matching for team meeting attendance.',
      'follow_ups_server_time trigger: completed_at (and due_at of a logged call) = now() for app users.',
    ],
    fixed: [
      'InvoicePanel: the drawer key bumps only after a change (no remount on the first load).',
      'Alka\'s 51 logged calls and 1 scheduled follow-up (computer 13 h 30 min ahead) moved back 13 h 30 min.',
      'MeetingsPage: admins (owner / support) pick My meetings (default), All team members or one member.',
      'workflow-runner: meet_mode webhook always reads member_email first (an old saved meet_var such as member_id only as a fallback). Deploy workflow-runner.',
    ],
  },
  {
    version: '0.19',
    date: '2026-11-17',
    title: 'Funnel graphs, unified leads table',
    summary: 'Migration 20261117130000_lead_list_extras_all: lead_list_extras takes p_sub null (every lead the caller sees).',
    new: [
      'FunnelDaySpend: Graph / List view; FunnelPage leads tab: category filter, DateRangePicker (last30), Graph (SpendLines unit count: all + per category) / List.',
      'FunnelLeadsTable: the Leads page\'s LeadCells (exported) for the funnel\'s business type, with CompleteModal, MeetingDrawer and StageMoveModal.',
    ],
    improved: [
      'LeadsPage: one column set for every business (LeadCells, kind pp / studio / default); extras loaded for any business; Calls column folded into Follow-ups done.',
      'BusinessProvider.switches counter; AppLayout redirects on a top-bar switch (hidden page → /dashboard, detail → its list).',
      'SpendLines: drawn at the box\'s measured width (ResizeObserver); count axis rounds to a multiple of 4.',
      'Enquiry / Inquiries copy → Lead(s); funnel template first stage \'Lead\'. OrdersPage: date and time on two lines. SubBusinessCards: top source removed.',
      'LeadsPage: NO_FUNNEL_LOST stands in for a Lost stage on leads without a funnel (lost_reason_id + temperature not_interested + note activity). QuickAddLead: Business select only under All businesses.',
    ],
  },
  {
    version: '0.18',
    date: '2026-11-16',
    title: 'Company Master and invoice kinds',
    summary: 'Migration 20261116190000_company_master_invoices; workflow-runner reads payments from bookings.paid_amount.',
    new: [
      'billing_companies: email, state_code, cin, pan, bank_holder / bank_name / bank_account / bank_branch / bank_ifsc, number_format ({N}, {NNNN}, {FY}, {PREFIX}) and next_no; private.company_next_no / next_invoice_no.',
      'businesses / sub_businesses.company_id and nongst_company_id; products.gst_name, hsn_code; leads.bill_company / bill_address / bill_state / bill_state_code / bill_gstin.',
      'invoices.kind (gst / nongst), seller and buyer (jsonb copies); invoice_create(orders, kind, company, rate, buyer, parts) saves the buyer on the lead; invoice_set_buyer.',
      'Migration 20261116200000_whatsapp_campaigns: wa_campaigns, wa_campaign_recipients (RLS whatsapp.campaign), whatsapp_logs.campaign_id and source \'campaign\'; RPCs wa_campaign_create / cancel / people / stats, wa_campaign_claim (service role); private.can_see_wa + policy for the whatsapp scope; public.wa_can (list / send / manage) used by whatsapp-templates; cron wa-campaigns every minute → private.kick_wa_campaigns.',
      'wa-campaign edge function: sends due campaigns ~1/s (50 s a call, 90 s lock), logs to whatsapp_logs and lead_messages; action backfill (x-cron-secret) fills past sends\' status from WATI getMessages (same number and template within 3 min).',
      'whatsapp-templates: permissions by wa_can, provider keys read with the service role.',
      'wati-webhook + migration 20261116210000_whatsapp_logs_wati_ids: whatsapp_logs.wati_ids keeps WATI\'s id, wamid and local id; status events (no number) match on them, else the number decoded from the wamid and that number\'s latest send without ids.',
    ],
    improved: [
      'Every booking is invoiced from its list: booking_invoice_link sets GST from the invoice (else none) and no invoice number on bookings; bookings_invoice_on_insert dropped; booking_invoice raises. check_orders takes any booking. The 32 booking invoices moved to invoices / invoice_payments (paid 5,97,720 kept).',
      'invoice_recalc skips the paid check and the part change while moving old invoices (bizdock.no_adjust).',
      'BusinessProvider: a selected business with one visible sub-business resolves to that sub-business; BusinessSwitcher shows one “Business · Sub” option for it and no switcher when a member has a single place.',
      'Stat cards computed from the filtered rows (OrdersPage, CustomersPage, MeetingsPage, BookingCalendarPage, CampaignsPage).',
      'WaBubble wrapper renamed .wa-tpl-msg (full width; .wa-msg is the chat bubble); .wa-chats height calc(100vh - 170px); template cards cap the preview at 220px with a fade.',
    ],
  },
  {
    version: '0.17',
    date: '2026-11-16',
    title: 'Default / Brand Deals types, orders and order invoices',
    summary: 'Migrations 20261115140000_default_type, 20261116100000_orders, 20261116120000_brand_deals_type, 20261116130000_orders_customer_on_add, 20261116160000_order_invoices.',
    new: [
      'Business types DEFAULT and BRAND-DEALS (seeded for every workspace; private.is_default_biz covers both): bookings without a time (bookings_check is now end_time >= start_time), no slot overlap check.',
      'Orders: bookings.order_no (ORD-0001 per business, private.order_counters, trigger bookings_order) and order_status (not_started / active / completed / cancelled; cancelled → status cancelled, else confirmed).',
      'booking_after_save: for DEFAULT / BRAND-DEALS any order not cancelled makes the lead a customer and Closed, paid or not; existing orders re-run.',
      'Tables invoices and invoice_payments (RLS via private.can_see_invoice) and bookings.invoice_id. Order invoices: invoice_create(orders, company, gst, rate, parts), invoice_add_orders, invoice_remove_order; private.check_orders (one client: customer, else lead, else name + phone; one business); private.next_invoice_no (same series as bookings).',
      'Triggers: bookings_a_invoice_link (GST from the invoice; orders carry no invoice number; amount locked once the invoice is fully paid), bookings_invoice_recalc → private.invoice_recalc (totals from the orders, paid can’t exceed the total, the change goes to the last unpaid part or a new Balance part), invoice_payments_sync (paid) and private.invoice_allocate (paid spread over the orders, oldest first), invoices_gst (GST to the orders).',
    ],
    improved: [
      'assign_booking_invoice / booking_invoice skip DEFAULT / BRAND-DEALS orders (their invoice is generated from the Orders list). Existing invoiced test orders became one-order invoices, their parts moved to invoice_payments.',
    ],
  },
  {
    version: '0.16',
    date: '2026-11-15',
    title: 'Lead category, form steps, meeting outcomes, funnel flow',
    summary: 'Migration 20261115100000_category_meetings and 20261114120000_funnel_flow; edge function meta-preview.',
    new: [
      'leads.temperature is the category: new / hot / warm / cold / not_interested / closed (default new). Triggers: leads_category_from_stage (won → closed, lost → not_interested), follow_ups_not_interested (a done follow-up whose outcome name says not interested), lead_submissions_vsl (an update-lead submission sets extra.vsl_form_at). Existing leads backfilled.',
      'meetings.status is scheduled (Upcoming) / done / no_show; meeting_drop_lead removed; old statuses mapped (qualified / not_qualified → done with the note prefixed, cancelled → no_show, past scheduled → done) with the Zoom trigger off.',
      'funnel_flow(p_funnel, p_from, p_to): impressions → link clicks → landing page views → leads (ads vs organic by linked campaign names) → stages reached (current stage or lead_activities) → revenue.',
      'meta-preview edge function: an ad’s preview frame from Facebook (/{ad_id}/previews), read only, token kept server side.',
    ],
  },
  {
    version: '0.15',
    date: '2026-11-13',
    title: 'Facebook Ads (Meta Marketing API)',
    summary: 'BizDock’s Meta app (Facebook Login for Business, system-user token, ads_read), daily per-ad numbers, funnel ad links and the funnel ads report.',
    new: [
      'meta-oauth function: start (config_id, response_type code) and Facebook’s return (code → never-expiring system-user token in meta_tokens, me/adaccounts → meta_ad_accounts), popup ends on /meta-connect. Secrets META_APP_ID, META_APP_SECRET, META_CONFIG_ID; appsecret_proof on every call.',
      'meta-ads function: per ad account (lock), campaigns / ad sets / ads every 3 hours (meta_structure_put), history in 30-day steps from backfill_from (continues in a new run), then the last 7 days once a day, else yesterday and today (meta_insights_put, level ad, time_increment 1). Cron meta-ads-pull every 3 hours; sync from the app (can_sync_meta).',
      'Tables meta_oauth_states, meta_tokens, meta_ad_accounts (gst_rate, kept on disconnect), meta_campaigns, meta_adsets, meta_ads, meta_names (every name, for matching leads), meta_insights, funnel_ad_links (whole campaign or ad set; one funnel per ad set, guarded).',
      'funnel_ads_report (spend with GST, falls back to ad_spend on days without Facebook numbers; leads, stages, revenue, collected; per day and per ad), ad_spend_compare and ad_spend_replace.',
      'meta-oauth action token: Add with a token — a system user’s token from the client’s Business Settings (for the BizDock app, ads_read), checked with Facebook (appsecret_proof) and saved the same way as a login (config.auth token); integration_id replaces the token of that connection.',
    ],
    improved: [
      'meta-ads pulls each ad account’s money (balance, amount_spent, spend_cap, is_prepay_account, account_status) into meta_ad_accounts.funds / funds_at (migration 20261113160000_meta_funds); funding_source_details is refused with ads_read, so prepaid left = spend_cap − amount_spent. With Manage ad account, funding_source_details comes through (payment method, coupons) but not the India funds wallet; prepay_balance is asked for too; card numbers are never read as funds; funds.raw keeps what Facebook sent. Tenant: funnelDaySpend for the funnel’s Spend per day; AdSpendCompare hidden.',
      'Tenant app: Facebook Ads Logs page (/integrations/facebook-ads/logs) reads meta_campaigns / meta_adsets / meta_ads and meta_insights for the dates, 1,000 rows per call (metaLogs), sums per campaign / ad set / ad in the browser; account_status shown as Account disabled etc.',
      'Tenant app: shared PromptBox / FormPromptTabs (src/integrations/PromptBox.tsx) for the Zoom, Callyzer, WATI and Facebook token side panels; watiPrompt in providers.ts (API Docs + webhook with the workspace’s wati-webhook URL).',
    ],
  },
  {
    version: '0.14',
    date: '2026-11-13',
    title: 'Callyzer, Paid Podcast import, calls by number',
    summary: 'Callyzer call logs pulled into calls, the old Paid Podcast CRM imported, and calls / WhatsApp matched to leads by number.',
    new: [
      'calls (Callyzer / manual / import, call_method, recording, AI fields) and ad_spend tables; one-time import staging (import_tokens, import_rows, import_put) and private.pp_import_run for the old Paid Podcast CRM.',
      'callyzer function (API v2.2): test / connect / sync from the app, cron every 5 minutes (callyzer-pull); synced_from / synced_to windows with a cursor, 1 request per 2 s, continues in a new run; callyzer_ingest keeps only calls to a lead’s number.',
      'callyzer_logs (calls of the picked business by number), lead_call_counts (calls · connected per lead), lead_list_extras (Paid Podcast list: last comment, follow-ups done, connected calls, pending follow-up, latest meeting).',
      'private.ph10 (a number’s last 10 digits) with indexes on leads and whatsapp_logs.',
    ],
    improved: [
      'calls readable with Call logs / Settings, else only calls to a number that is a lead the person can see; whatsapp_logs readable on any lead with that number.',
      'lead_list_extras checks access once per lead and counts in one pass (no statement timeout).',
      'Team level rule: guard_member_level and can_manage_member allow the same level (not above, not the Owner, not your own role).',
    ],
  },
  {
    version: '0.13',
    date: '2026-11-12',
    title: 'Connect with Zoom (OAuth)',
    summary: 'Zoom accounts connected through BizDock’s own Zoom app (OAuth popup) instead of a Server-to-Server app per workspace.',
    new: [
      'zoom-oauth function: start (state), Zoom’s return (code → tokens, users/me → the Zoom row in integrations with config.auth oauth), again / done for an already-connected login; the popup ends on the app’s /zoom-connect page. Secrets ZOOM_OAUTH_CLIENT_ID / ZOOM_OAUTH_CLIENT_SECRET.',
      'zoom_oauth_states and zoom_oauth_tokens (server only); can_manage_integrations and zoom_oauth_result RPCs.',
      'zoom function: tokens of connected-with-Zoom accounts renewed with their refresh key (rotated, safe for parallel calls); lost → status error, Reconnect.',
      'Tenant app: public /privacy-policy, /terms and /support pages (linked from BizDock’s Zoom app listing) and /zoom-connect (where the popup ends).',
      'saveIntegration returns the row id; Add with keys checks a Zoom Server-to-Server account with the zoom function’s test right after saving.',
    ],
  },
  {
    version: '0.12',
    date: '2026-11-10',
    title: 'Webinars, WhatsApp logs, webinar date widget',
    summary: 'Database and function changes for the Webinar business type, its Zoom meetings and workflows, WhatsApp logs and the webinar date widget.',
    new: [
      'business_types (code fixed by a guard) with the WEBINAR type; webinar_hosts, products (kind product) and purchases / purchase_payments (paid amount kept by a trigger).',
      'webinars (repeat once / dates / weekly, stop date, skipped dates, join slug and WhatsApp group slug, lead categories, registration cutoff) and webinar_registrations (join link, short link, category and its name, minutes attended); a webinar-roll cron makes each next date (an event with a Zoom meeting) at the registration cutoff.',
      'webinar_groups (a WhatsApp group invite link per date); webinar_link_open (join link → the date on until it ends; group link → the date open for registration), webinar_link_taken (while typing), webinar_next_after (the next date), webinar_widget (public: the date open for registration).',
      'Zoom function: webinar dates as meetings with registration required (last name and phone required, Zoom emails off), registering leads (placeholder email when they have none), polls for meetings.',
      'Workflow runner: Register for webinar, Wait until Zoom data is in, Get webinar analytics with the webinar’s own categories by minutes attended; webinar, next webinar and WhatsApp group link variables; Before / After webinar runs per date.',
      'leads.webinar_category kept from the latest categorization; login_email_for_phone for mobile login (failed tries limited).',
      'whatsapp_logs and whatsapp_hooks; wati-webhook function (delivered / read / failed and replies); whatsapp-templates send action; the runner logs every send.',
      'widgets kind webinar_date.',
      'webinars.moved_dates (dates rescheduled on their own, with their own times) and webinar_reschedule (only this / this and all future, kept between the dates around it; moves the event, its WhatsApp group and re-times waiting reminders); the next date and Next webinar fields use the moved times.',
      'webinar_delete_date: calls off a date, stops its runs and optionally moves its registrations to the next date (moved_to_event / moved_to_date) and runs the registration workflow for each; webinar_notices (rescheduled / cancelled WhatsApp) sent by the workflow runner before the runs.',
    ],
  },
  {
    version: '0.11',
    date: '2026-11-04',
    title: 'Booking Calendar fields, workflow runner upgrades',
    summary: 'Database and function changes for booking calendar fields, Wait for event and faster workflow timing.',
    new: [
      'widget_public gives a booking calendar’s own fields; widget_bookings.answers keeps each booking’s answers; widget-book checks required fields / options and posts the answers to the workflow.',
      'widget_member_email(member): a booking calendar team member’s email for widget editors (the workflow sample’s member_email).',
      'Workflow runner: Wait for event (until before / after a date-time field or the webinar); the team member from the webhook found by email (member_name / member_phone for later steps).',
    ],
    improved: [
      'Workflow runner cron every 10 seconds (was every minute), so timed messages go out on time.',
      'widget-book sends name, phone, email, meeting_start / meeting_end, member_email and widget (member id / name / phone, booking id and the split date / time fields dropped).',
    ],
  },
  {
    version: '0.10',
    date: '2026-11-03',
    title: 'Widgets: Booking Calendar',
    summary: 'Database and function changes for the Widgets module, the Booking Calendar and the workflow steps it uses.',
    new: [
      'Widgets as a tenant module (Pride turned on); widgets (booking_calendar: config, code, round-robin last member) and widget_bookings (held slots) with access by the widgets permission.',
      'widget_public(code), widget_slots(code, from, to) — slots in India time with free / total team members (busy = BizDock meetings or held slots of live widgets) — and widget_book(...) for the booking (lock, still free, round robin, hold).',
      'widget-book edge function (public): books the slot and posts the booking (visitor, slot, team member) to the widget’s own workflow hook.',
      'workflow_create_lead(funnel, data, note): adds a lead like a form post (first stage, source, activity note).',
      'Workflow runner: Get lead details matches phone or email and can add the lead when not found (create_missing); Create Zoom meeting can meet with the team member the webhook sent (meet_mode webhook).',
    ],
  },
  {
    version: '0.9',
    date: '2026-11-03',
    title: 'Get lead details, run controls and template tools',
    summary: 'Database and function changes for the workspace address, template media, Get lead details, Lead date fields and cancelling runs.',
    new: [
      'tenant_domains.base_path; resolve_tenant returns app_url (primary domain + folder); saved localhost link bases fixed.',
      'wa-media storage bucket (public, 16 MB; jpeg, png, mp4, 3gpp, pdf) for WhatsApp template header files, written by settings editors.',
      'Workflow runner: Get lead details step (lead_lookup) — newest lead of the workflow’s sub-business by phone (last 10 digits) or email; the run takes that lead (workflow_runs.lead_id, state.lead_found) and its fields win from then on; “Lead not found” fails the run.',
      'Workflow runner: {{lead_date}} and {{lead_datetime}} (India time) on every run.',
      'workflow_cancel(run): stops a queued / waiting run (needs workflows edit), with “Cancelled by <name>”.',
    ],
    improved: [
      'Workflow runner: short links use the workspace’s own address from tenant_domains, not what the builder saved.',
      'whatsapp-templates: shows WATI’s / Meta’s reason (error_user_title / error_user_msg) when a template is refused, and logs WATI’s reply.',
    ],
  },
  {
    version: '0.8',
    date: '2026-10-30',
    title: 'Zoom, webhook workflows and an easier builder',
    summary: 'Database and function changes for Zoom, workflow webhooks, Go to workflow, Bulk WhatsApp timing and lead purpose / source.',
    new: [
      'Zoom accounts as integrations (provider zoom, several per workspace) and zoom_account_options(); Zoom columns on meetings and events; zoom_attendance and zoom_comments; private.kick_zoom triggers; zoom edge function (sync, delete, pull, test, book_meeting, create_adhoc); zoom-pull cron every 5 minutes with retries.',
      'workflow_hooks (own webhook per workflow: key, field_map, test mode, sample), workflow_hook_ensure / workflow_hook_regenerate, private.workflow_hook_submit from webhook_submit; workflow_runs.payload; trigger webhook_call.',
      'workflow_turns and workflow_next_turn() for round robin in the Create Zoom meeting step.',
      'Workflow runner: Create Zoom meeting step, Go to workflow (passes only its fields; fills the next workflow’s hook test / sample), Bulk WhatsApp anchor (start or a field) with before / after per message.',
      'ingest_lead: purpose saved on the lead; a field mapped to lead_source sets source_id by name (added to lead_sources when new).',
      'Workflow runner: Switch / Yes-No steps run (first matching path; none ends the run); conditions in / starts / ends; {{submitted_at}}; Generate link {{x_full_url}} / {{x_parameters}}.',
      'Workflow runner: conditions on run values (v:<key>, webhook fields / earlier steps) for Switch, Yes-No and the Bulk stop, without a lead; {{x_date}} / {{x_time}} / {{x_datetime}} of any date / time value (India time) in messages, links and passed fields.',
    ],
    improved: [
      'Meeting webhook (create_meeting) only logs the submission and a note.',
      'workflow_rerun() keeps the post’s fields (payload / submission data).',
    ],
  },
  {
    version: '0.7',
    date: '2026-10-28',
    title: 'Smarter webhooks and workflows',
    summary: 'Database and function changes for webhook actions, generated links and workflow conditions.',
    new: [
      'funnel_webhooks.action (create_lead / update_lead / create_meeting / purchase) and match_by (phone / email / both); webhook_submit does each one; lead_submissions.action / result (incl. no_match).',
      'Field mapping: extra:<name>, Tags (private.tag_list); lead-webhook keeps lists as one field and flattens nested JSON.',
      'short_links table and short_link_open(); workflow runner Generate link step (run variables kept in workflow_runs.state).',
      'Workflow runner conditions on any lead / extra field, tags, meetings and payments; workflow_rerun().',
      'meetings.assigned_to (team member) and private.member_by_name(); funnel_webhooks.meet_mode (owner / single / round_robin), meet_members and meet_cursor; create_meeting assigns the named team member, else per meet_mode.',
    ],
  },
  {
    version: '0.6',
    date: '2026-10-26',
    title: 'Paid Podcast flow',
    summary: 'Database changes for the Paid Podcast flow.',
    new: [
      'meetings table (lead, date, time, mode, link / location, status, outcome note, reschedule history) with RLS on the meetings permission; Not qualified moves the lead to its funnel’s Lost stage.',
      'Shared studio: Studio Rental and Paid Podcast bookings (not cancelled) can’t overlap; studio_busy() lists the studio’s bookings (slot only) for both calendars.',
      'Workflow runner: Bulk WhatsApp step (messages timed from the run’s start, stop condition checked before each one); workflow_runs.state keeps its progress.',
    ],
  },
  {
    version: '0.5',
    date: '2026-10-26',
    title: 'Studio rental flow completed',
    summary: 'Database changes for the Studio Rental flow.',
    new: [
      'Funnel lead owner: funnels.assign_mode (none / single / round_robin), assign_members and assign_cursor; a trigger gives new funnel leads without an owner their owner, skipping inactive members.',
      'Workflow runner: WhatsApp to a custom number; purpose and the lead\'s extra fields as message variables.',
    ],
  },
  {
    version: '0.4',
    date: '2026-10-23',
    title: 'Sub-business access and the data behind services and payment plans',
    summary: 'Database changes for the client feedback release.',
    new: [
      'Services on bookings (booking_items) and payment plans: booking_payments with label, due date and Pending / Paid status; only paid parts count as received.',
      'Invoice number given when a booking is created (per business, INV/26-27/0001).',
      'Sub-business access per team member (member_businesses.sub_business_ids), enforced on leads, bookings, their items and payments, and funnels.',
      'Workflow runner: workflow_runs table, form submissions start runs, workflow-runner function (every minute + right after a submission) sends WATI templates and handles Wait steps.',
      'Workflow test run: workflow_test_run() starts a run with typed-in details (workflow_runs.is_test, test_data).',
      'businesses.has_sub_businesses and businesses.type (a business without sub-businesses has a type of its own).',
    ],
  },
  {
    version: '0.3',
    date: '2026-10-21',
    title: 'Connections per client and the Podcast Studio flow',
    summary: 'Choose which outside services each client can connect, and the data behind their new Podcast Studio flow.',
    new: [
      'Connections for each client: allow WhatsApp and pick its provider (WATI, Dovesoft, AiSensy, Meta), and allow Facebook Ads, Callyzer, Zoom, Voice Call and Perisclaw.',
      'Sub-businesses for each business, with leads, funnels and bookings linked to them.',
      'Funnel webhooks, Google Sheet sync every minute and the WhatsApp templates connection behind each client’s workspace.',
    ],
    improved: [
      'Booking invoices are numbered per business when there is no billing company.',
    ],
  },
  {
    version: '0.2',
    date: '2026-10-12',
    title: 'Clients, their workspaces and every module behind them',
    summary: 'Set up clients and power their CRM workspaces.',
    new: [
      'Clients: add, edit and remove clients, each with their own web addresses, logo, colours and app name.',
      'Businesses and branches for each client, with optional GST details.',
      'Roles and team: role levels and ready-made access presets for each client’s team.',
      'The data behind each client’s workspace: funnels, leads, follow-ups, customers, sales, collections, payments, calendar and attendance, each with rules for who can see what.',
    ],
    improved: [
      'The Muzic Lover look across the app, keeping BizDock’s colours and logo.',
      'Forms: tighter spacing, and drawers that scroll to the end.',
    ],
    fixed: [
      'The logout box no longer shows behind the page.',
      'Dropdowns inside cards are no longer cut off.',
      'The page no longer slides sideways when you scroll on a trackpad.',
    ],
    removed: ['Plans are hidden from client screens for now.'],
  },
  {
    version: '0.1',
    date: '2026-10-08',
    title: 'Login, Dashboard, Profile and What’s New',
    summary: 'The first version of BizDock.',
    new: [
      'Login with email and password, plus “Forgot Password?” to get a reset link by email.',
      'Dashboard with a welcome message and stat cards for Leads, Follow-ups, Payments and Profit (numbers come later).',
      'My Profile: see your name, email, phone and role, edit your name and phone, and reset your password.',
      'What’s New: this page, listing every version and what it added.',
    ],
  },
]
