// workflow-runner, part 2: Zoom / webinars, Bulk WhatsApp timing, WhatsApp sends (split from index.ts only for size)
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.49.4'
import { interaktSend } from '../_shared/interakt.ts'
import { waAccount } from '../_shared/wa_account.ts'
import { hellorixSend } from '../_shared/hellorix_wa.ts'
import { json, leadInfo, makeShortLink, varKey, type Ctx, type Node, type Run } from './index.ts'

export async function appUrl(admin: SupabaseClient, tenantId: string) {
  const { data } = await admin.from('tenant_domains').select('domain, base_path').eq('tenant_id', tenantId).order('is_primary', { ascending: false }).order('created_at').limit(1).maybeSingle()
  if (!data?.domain) return ''
  const path = String(data.base_path ?? '').replace(/^\/+|\/+$/g, '')
  return `https://${data.domain}${path ? `/${path}` : ''}`
}

/** a date-time a form / booking tool sent: ISO with a zone, "2026-11-02 16:00" (India time), or epoch s / ms */
export function parseWhen(raw: unknown): number | null {
  const v = String(raw ?? '').trim()
  if (!v) return null
  if (/^\d{12,}$/.test(v)) return Number(v)
  if (/^\d{9,11}$/.test(v)) return Number(v) * 1000
  if (/(Z|z|[+-]\d\d:?\d\d)$/.test(v)) {
    const t = Date.parse(v.replace(' ', 'T'))
    return Number.isNaN(t) ? null : t
  }
  const m = v.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?/)
  if (!m) return null
  const t = Date.parse(`${m[1]}T${m[2].padStart(2, '0')}:${m[3]}:${m[4] ?? '00'}+05:30`)
  return Number.isNaN(t) ? null : t
}
/** India date + HH:MM of a moment */
export const istParts = (t: number) => {
  const iso = new Date(t + 330 * 60_000).toISOString()
  return { date: iso.slice(0, 10), time: iso.slice(11, 16) }
}
/** "29 Oct 2026 5pm-8pm" (India time; "5:30pm" when not on the hour) */
function whenText(date: string, start: string, end: string) {
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  const [y, mo, dd] = date.split('-').map(Number)
  const t = (hm: string) => {
    const [h, m] = hm.split(':').map(Number)
    const h12 = h % 12 === 0 ? 12 : h % 12
    return `${h12}${m ? `:${String(m).padStart(2, '0')}` : ''}${h < 12 ? 'am' : 'pm'}`
  }
  return `${dd} ${months[mo - 1]} ${y} ${t(start)}-${t(end)}`
}
const plusMinutes = (date: string, time: string, mins: number) => istParts(Date.parse(`${date}T${time}:00+05:30`) + mins * 60_000)

/**
 * Create Zoom meeting step. When: the date-time the webhook sent (its start / end fields), or the date and
 * start / end time picked on the step (India time). For a lead it adds the meeting (with the team member: the lead's owner,
 * one person, or round robin) and creates its Zoom meeting; a test run only creates the Zoom meeting.
 */
export async function makeZoomMeeting(admin: SupabaseClient, run: Run, n: Node, d: Record<string, unknown>, ctx: Ctx) {
  // used only when no end time is known
  const duration = Math.max(15, Number(d.duration) || 60)
  let date: string
  let time: string
  let endDate: string
  let endTime: string
  if (d.use_webhook) {
    let sent: Record<string, unknown> = (run.is_test ? run.test_data : run.payload) ?? {}
    const subId = run.submission_id ?? run.state?.sub ?? null
    if (!run.is_test && !run.payload && subId) {
      const { data: sub } = await admin.from('lead_submissions').select('data').eq('id', subId).maybeSingle()
      sent = (sub?.data ?? {}) as Record<string, unknown>
    }
    const startKey = String(d.start_var || 'meeting_start')
    const t0 = parseWhen(sent[startKey])
    if (t0 == null) throw new Error(`The webhook didn't send a readable date-time in "${startKey}".`)
    ;({ date, time } = istParts(t0))
    const t1 = d.end_var ? parseWhen(sent[String(d.end_var)]) : null
    ;({ date: endDate, time: endTime } = t1 != null && t1 > t0 ? istParts(t1) : istParts(t0 + duration * 60_000))
  } else {
    // the date and the start / end time picked on the step
    time = /^\d{2}:\d{2}$/.test(String(d.time ?? '')) ? String(d.time) : '11:00'
    date = String(d.date ?? '')
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Pick the date of the Zoom meeting.')
    const end = String(d.end_time ?? '')
    if (/^\d{2}:\d{2}$/.test(end) && end > time) {
      endDate = date
      endTime = end
    } else ({ date: endDate, time: endTime } = plusMinutes(date, time, duration))
  }
  // a meeting stays within its day
  if (endDate !== date || endTime <= time) endTime = '23:59'
  const topic = fill(String(d.topic ?? '').trim() || 'Meeting with {{name}}', ctx.vars).trim() || 'Meeting'
  const { data: secret } = await admin.rpc('workflow_cron_secret')
  const callZoom = async (body: Record<string, unknown>) => {
    const res = await fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/zoom`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-cron-secret': String(secret ?? '') },
      body: JSON.stringify(body),
    })
    const z = await res.json().catch(() => ({}))
    if (!res.ok || !z.join_url) throw new Error(z.error ?? `Zoom error ${res.status}`)
    return z as { id: string; join_url: string; password?: string }
  }
  const vars = (z: { id: string; join_url: string; password?: string }) => ({
    zoom_link: String(z.join_url),
    zoom_meeting_id: String(z.id),
    zoom_password: String(z.password ?? ''),
    zoom_date: date,
    zoom_time: time,
    zoom_date_time: whenText(date, time, endTime),
    zoom_start: `${date} ${time}`,
  })

  // test run / no lead: only the Zoom meeting
  if (!run.lead_id || run.is_test) {
    const mins = Math.max(15, (Date.parse(`${date}T${endTime}:00+05:30`) - Date.parse(`${date}T${time}:00+05:30`)) / 60_000)
    const z = await callZoom({ action: 'create_adhoc', tenant_id: run.tenant_id, account: d.account || null, topic, start: `${date}T${time}`, duration: mins })
    return { id: String(z.id), when: `${date} ${time}`, host: null as string | null, vars: vars(z) }
  }

  // who takes it
  const { data: lead } = await admin.from('leads').select('id, tenant_id, business_id, sub_business_id, funnel_id, owner_id').eq('id', run.lead_id).maybeSingle()
  if (!lead) throw new Error('The lead was deleted.')
  let host: string | null = null
  if (d.meet_mode === 'single' || d.meet_mode === 'round_robin') {
    const picked = ((d.meet_members ?? []) as string[]).filter(Boolean)
    const { data: act } = picked.length ? await admin.from('tenant_members').select('id').in('id', picked).eq('status', 'active') : { data: [] }
    const ok = new Set((act ?? []).map((m) => m.id as string))
    const pool = picked.filter((id) => ok.has(id))
    if (pool.length && d.meet_mode === 'single') host = pool[0]
    else if (pool.length) {
      const { data: turn } = await admin.rpc('workflow_next_turn', { p_workflow: run.workflow_id, p_node: n.id })
      host = pool[((Number(turn) || 1) - 1) % pool.length]
    }
  } else if (d.meet_mode === 'webhook') {
    // the team member the webhook sent: the Booking Calendar sends their email (member_email); older steps kept another
    // field (e.g. member_id, no longer sent), used only when there is no member_email
    const who = String(varValue(ctx.vars, 'member_email') || (d.meet_var ? varValue(ctx.vars, String(d.meet_var)) : '') || '').trim()
    let mid: string | null = null
    if (/^[0-9a-f-]{36}$/i.test(who)) {
      const { data: m } = await admin.from('tenant_members').select('id').eq('id', who).eq('tenant_id', run.tenant_id).eq('status', 'active').maybeSingle()
      mid = m?.id ?? null
    } else if (who.includes('@')) {
      const { data: ps } = await admin.from('profiles').select('id').ilike('email', who.replace(/[%_]/g, '\\$&'))
      const ids = (ps ?? []).map((p) => p.id as string)
      const { data: m } = ids.length
        ? await admin.from('tenant_members').select('id').in('user_id', ids).eq('tenant_id', run.tenant_id).eq('status', 'active').limit(1).maybeSingle()
        : { data: null }
      mid = m?.id ?? null
    }
    host = mid ?? lead.owner_id ?? null
  } else host = lead.owner_id ?? null
  let sub = lead.sub_business_id
  if (!sub && lead.funnel_id) {
    const { data: f } = await admin.from('funnels').select('sub_business_id').eq('id', lead.funnel_id).maybeSingle()
    sub = f?.sub_business_id ?? null
  }

  const { data: m, error } = await admin
    .from('meetings')
    .insert({ tenant_id: run.tenant_id, business_id: lead.business_id, sub_business_id: sub, lead_id: lead.id, meeting_date: date, start_time: time, end_time: endTime, mode: 'online', assigned_to: host })
    .select('id')
    .single()
  if (error) throw new Error(`Could not add the meeting: ${error.message}`)
  const z = await callZoom({ action: 'book_meeting', meeting_id: m.id, account: d.account || null, topic })
  const { data: who } = host ? await admin.from('tenant_members').select('profiles(full_name, email, phone)').eq('id', host).maybeSingle() : { data: null }
  const hostProfile = (who as { profiles?: { full_name?: string; email?: string; phone?: string } } | null)?.profiles ?? null
  const hostName = (hostProfile?.full_name ?? null) as string | null
  await admin.from('lead_activities').insert({
    tenant_id: run.tenant_id,
    lead_id: lead.id,
    kind: 'note',
    note: `Meeting booked by workflow for ${date} ${time}${hostName ? ` · with ${hostName}` : ''} · Zoom ${z.join_url}`,
  })
  // the team member it went to, for later messages ({{member_name}}, {{member_email}}, {{member_phone}})
  const member = d.meet_mode === 'webhook' ? { member_name: hostName ?? '', member_email: hostProfile?.email ?? '', member_phone: hostProfile?.phone ?? '' } : {}
  return { id: String(z.id), when: `${date} ${time}`, host: hostName, vars: { ...vars(z), ...member } }
}

// ---------------- webinars ----------------
type Row = Record<string, unknown>

/**
 * The webinar date's WhatsApp message to its registrants (webinar_notices): rescheduled (its new date) or cancelled
 * (with "Next webinar"), one template with its variables filled from the lead and the date.
 */
export async function sendNotices(admin: SupabaseClient) {
  for (let batch = 0; batch < 4; batch++) {
    const { data: rows, error } = await admin.rpc('webinar_claim_notices', { p_limit: 50 })
    if (error || !rows?.length) return
    for (const n of rows as Row[]) {
      try {
        const { data: ev } = await admin.from('events').select('*').eq('id', String(n.event_id)).maybeSingle()
        if (!ev) throw new Error('The webinar date was deleted.')
        const info = await leadInfo(admin, String(n.lead_id))
        const ctx: Ctx = { tenantId: String(n.tenant_id), leadPhone: info.leadPhone, vars: { ...info.vars, ...(await webinarVars(admin, ev, String(n.lead_id))) } }
        const run = { id: String(n.id), tenant_id: String(n.tenant_id), workflow_id: '', lead_id: String(n.lead_id), is_test: false } as Run
        const template = String(n.template)
        const to = waNumber(ctx.leadPhone)
        const logRow = { tenant_id: run.tenant_id, direction: 'out', phone: to, lead_id: run.lead_id, template, source: 'app', sent_by: n.created_by ?? null }
        try {
          if (!to) throw new Error('The lead has no valid phone number.')
          await sendTemplate(admin, run, { params: n.params ?? {}, template_body: n.template_body ?? '', wa_account: n.account_id ?? null }, ctx, to, template, n.kind === 'cancel' ? 'Webinar cancelled' : 'Webinar rescheduled', logRow)
        } catch (e) {
          await admin.from('whatsapp_logs').insert({ ...logRow, status: 'failed', error: (e as Error).message.slice(0, 300) })
          throw e
        }
        await admin.from('webinar_notices').update({ status: 'sent', sent_at: new Date().toISOString(), error: null }).eq('id', n.id)
      } catch (e) {
        await admin.from('webinar_notices').update({ status: 'failed', error: (e as Error).message.slice(0, 300) }).eq('id', n.id)
      }
    }
  }
}
const hm = (t: unknown) => String(t ?? '').slice(0, 5)

/** the zoom function (as the database calls it) */
async function zoomFn(admin: SupabaseClient, body: Record<string, unknown>) {
  const { data: secret } = await admin.rpc('workflow_cron_secret')
  const res = await fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/zoom`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-cron-secret': String(secret ?? '') },
    body: JSON.stringify(body),
  })
  const z = await res.json().catch(() => ({}))
  if (!res.ok || z.error) throw new Error(z.error ?? `Zoom error ${res.status}`)
  return z as Record<string, string>
}

/** a webinar date's values for messages (and the lead's own link on it) */
export async function webinarVars(admin: SupabaseClient, ev: Row, leadId: string | null): Promise<Record<string, string>> {
  const { data: reg } = leadId
    ? await admin.from('webinar_registrations').select('join_url, short_link').eq('event_id', String(ev.id)).eq('lead_id', leadId).maybeSingle()
    : { data: null }
  return { ...webinarVarsOf(ev, reg), webinar_group_link: await groupLink(admin, ev), webinar_common_link: await commonLink(admin, ev), ...(await nextVars(admin, ev)) }
}
/** "Next webinar" fields: the webinar's next date after this one (made, else by its repeat); empty when there's none */
async function nextVars(admin: SupabaseClient, ev: Row): Promise<Record<string, string>> {
  const keys = ['next_webinar_title', 'next_webinar_date', 'next_webinar_time', 'next_webinar_start', 'next_webinar_end', 'next_webinar_date_time']
  const none = Object.fromEntries(keys.map((k) => [k, '']))
  if (!ev.webinar_id) return none
  const { data } = await admin.rpc('webinar_next_after', { p_event: String(ev.id) })
  const n = (Array.isArray(data) ? data[0] : data) as { event_date?: string; start_time?: string; end_time?: string; title?: string } | null
  if (!n?.event_date) return none
  const start = hm(n.start_time) || '00:00'
  const end = hm(n.end_time) || start
  return {
    next_webinar_title: String(n.title ?? ''),
    next_webinar_date: n.event_date,
    next_webinar_time: start,
    next_webinar_start: `${n.event_date} ${start}`,
    next_webinar_end: `${n.event_date} ${end}`,
    next_webinar_date_time: whenText(n.event_date, start, end),
  }
}
/** {{webinar_common_link}}: the webinar's common join link (<app>/<its link>), the same for everyone: opens the Zoom of the date that's on now, else the next */
async function commonLink(admin: SupabaseClient, ev: Row) {
  if (!ev.webinar_id) return ''
  const { data: w } = await admin.from('webinars').select('slug').eq('id', String(ev.webinar_id)).maybeSingle()
  if (!w?.slug) return ''
  const base = await appUrl(admin, String(ev.tenant_id))
  return base ? `${base}/${w.slug}` : ''
}
/** {{webinar_group_link}}: the webinar's WhatsApp group link (<app>/<its link>), which opens the current date's group */
async function groupLink(admin: SupabaseClient, ev: Row) {
  if (!ev.webinar_id) return ''
  const { data: w } = await admin.from('webinars').select('wa_slug').eq('id', String(ev.webinar_id)).maybeSingle()
  if (!w?.wa_slug) return ''
  const base = await appUrl(admin, String(ev.tenant_id))
  return base ? `${base}/${w.wa_slug}` : ''
}
export function webinarVarsOf(ev: Row, reg: { join_url?: string | null; short_link?: string | null } | null): Record<string, string> {
  const date = String(ev.event_date)
  const start = hm(ev.start_time) || '00:00'
  const end = hm(ev.end_time) || start
  const short = String(reg?.short_link ?? '')
  return {
    webinar_title: String(ev.title ?? ''),
    webinar_date: date,
    webinar_time: start,
    webinar_start: `${date} ${start}`,
    webinar_end: `${date} ${end}`,
    webinar_date_time: whenText(date, start, end),
    webinar_join_link: String(reg?.join_url ?? ''),
    webinar_short_link: short,
    webinar_short_link_code: short ? short.split('/').pop() ?? '' : '',
    event_title: String(ev.title ?? ''),
    event_date: niceDate(date),
    event_time: niceTime(start),
    event_link: short || String(reg?.join_url ?? '') || String(ev.meeting_link ?? ''),
  }
}

/** the webinar date of this run: its own (Before / After webinar), the one registered earlier in it, else the lead's latest */
/**
 * Get recording link: the webinar date's Zoom recording as a link anyone can open to watch it (<app>/zoom/<token>, the
 * video only, never expiring; one link per recording, made once). Null while the recording isn't in yet.
 */
export async function recordingLink(admin: SupabaseClient, ev: Row): Promise<string | null> {
  const { data: rec } = await admin
    .from('meeting_recordings')
    .select('id, tenant_id')
    .eq('event_id', String(ev.id))
    .eq('source', 'zoom')
    .order('created_at')
    .limit(1)
    .maybeSingle()
  if (!rec) return null
  const { data: had } = await admin
    .from('recording_share_links')
    .select('token')
    .eq('recording_id', rec.id)
    .is('created_by', null)
    .is('expires_at', null)
    .eq('show_video', true)
    .limit(1)
    .maybeSingle()
  let token = (had?.token as string | undefined) ?? ''
  if (!token) {
    const { data: made, error } = await admin.from('recording_share_links').insert({ tenant_id: rec.tenant_id, recording_id: rec.id, show_video: true, created_by: null }).select('token').single()
    if (error) throw new Error(error.message)
    token = String(made.token)
  }
  const base = await appUrl(admin, String(rec.tenant_id))
  return base ? `${base}/zoom/${token}` : null
}

export async function runEvent(admin: SupabaseClient, run: Run, wf: Row, state: NonNullable<Run['state']>): Promise<Row | null> {
  let id = run.event_id ?? state.event_id ?? null
  if (!id && run.lead_id) {
    let q = admin.from('webinar_registrations').select('event_id').eq('lead_id', run.lead_id)
    if (wf.webinar_id) q = q.eq('webinar_id', String(wf.webinar_id))
    const { data } = await q.order('created_at', { ascending: false }).limit(1).maybeSingle()
    id = (data?.event_id as string | undefined) ?? null
  }
  if (!id) return null
  const { data: ev } = await admin.from('events').select('*').eq('id', id).maybeSingle()
  return (ev as Row | null) ?? null
}

/**
 * Register for webinar: the lead on the webinar's coming date (the next one; if one is on now, the one after), on Zoom
 * with their own join link (and a short link of it). Registering again for the same date gives the same link.
 * "Who joins each date?" (webinars.reg_mode): "Day 1's people only" always Day 1, until its registration closes;
 * "Day 1's people + new registrations" the coming date. The zoom function's day1_copy then puts them on the later dates.
 */
export async function registerWebinar(admin: SupabaseClient, run: Run, wf: Row, d: Record<string, unknown>, ctx: Ctx): Promise<{ wait: string } | { eventId: string; vars: Record<string, string>; detail: string }> {
  if (!run.lead_id) throw new Error(run.is_test ? 'A test run has no lead to register: try it with a real form post.' : 'No lead to register: add a Get lead details step before this one.')
  let webinarId = String(d.webinar_id ?? '') || String(wf.webinar_id ?? '')
  if (!webinarId && wf.funnel_id) {
    const { data } = await admin.from('webinars').select('id').eq('funnel_id', String(wf.funnel_id)).is('archived_at', null).order('created_at', { ascending: false }).limit(1).maybeSingle()
    webinarId = (data?.id as string | undefined) ?? ''
  }
  if (!webinarId) throw new Error('Pick the webinar to register for.')
  const { data: w } = await admin.from('webinars').select('id, title, tenant_id, archived_at, reg_mode, needs_registration').eq('id', webinarId).maybeSingle()
  if (!w || w.tenant_id !== run.tenant_id || w.archived_at) throw new Error('The webinar was deleted.')
  // Leads → Webinars board: the run is for one session (the lead was moved to it); otherwise the coming date
  let eventId: string | null = null
  if (run.event_id) {
    const { data: pick } = await admin.from('events').select('id, webinar_id, is_cancelled').eq('id', run.event_id).maybeSingle()
    if (pick && pick.webinar_id === webinarId && !pick.is_cancelled) eventId = String(pick.id)
  }
  if (!eventId) {
    // the coming date; "Day 1's people only": Day 1 (the later dates follow by themselves), none once it closed
    const { data: up, error } = await admin.rpc('webinar_reg_event', { p_webinar: webinarId })
    if (error) throw new Error(error.message)
    eventId = up ? String(up) : null
  }
  if (!eventId && w.needs_registration === false) throw new Error(`“${w.title}” has no registration (Need registration? is off): people join with its join link.`)
  if (!eventId && w.reg_mode === 'day1') throw new Error(`Registration for “${w.title}” is closed: only Day 1’s people join it.`)
  if (!eventId) throw new Error(`“${w.title}” has no coming date to register for.`)
  const { data: ev } = await admin.from('events').select('*').eq('id', String(eventId)).maybeSingle()
  if (!ev) throw new Error('The webinar date was deleted.')
  if (!ev.zoom_webinar_id) {
    if (ev.zoom_error) throw new Error(`The Zoom webinar of ${niceDate(ev.event_date)} couldn't be made: ${ev.zoom_error}`)
    if (!ev.zoom_account_id) throw new Error('The webinar has no Zoom account.')
    return { wait: `The Zoom webinar of ${niceDate(ev.event_date)} isn't ready yet.` }
  }

  let { data: reg } = await admin.from('webinar_registrations').select('*').eq('event_id', ev.id).eq('lead_id', run.lead_id).maybeSingle()
  let fresh = false
  // moved back to a session they were taken off: registered on Zoom afresh
  if (!reg || !reg.join_url) {
    const { data: lead } = await admin.from('leads').select('first_name, last_name, email, phone').eq('id', run.lead_id).maybeSingle()
    // no email: the Zoom function registers them with <phone>@noemail.bizdock.in
    const email = String(lead?.email ?? '').trim()
    const z = await zoomFn(admin, { action: 'register', event_id: ev.id, email, first_name: lead?.first_name ?? '', last_name: lead?.last_name ?? '', phone: lead?.phone ?? '' })
    const { data: ins, error: insErr } = await admin
      .from('webinar_registrations')
      .upsert({ tenant_id: run.tenant_id, webinar_id: webinarId, event_id: ev.id, lead_id: run.lead_id, registrant_id: z.registrant_id || null, join_url: z.join_url }, { onConflict: 'event_id,lead_id' })
      .select('*')
      .single()
    if (insErr) throw new Error(insErr.message)
    reg = ins
    fresh = true
    await admin.from('lead_activities').insert({
      tenant_id: run.tenant_id,
      lead_id: run.lead_id,
      kind: 'note',
      note: `Registered for the webinar “${ev.title}” on ${niceDate(ev.event_date)} at ${niceTime(hm(ev.start_time))}`,
    })
  }
  if (d.short_link !== false && reg && reg.join_url && !reg.short_link) {
    const s = await makeShortLink(admin, run, { url: reg.join_url, var: 'webinar_short_link', base_url: d.base_url }, ctx)
    await admin.from('webinar_registrations').update({ short_link: s.short }).eq('id', reg.id)
    reg.short_link = s.short
  }
  const vars: Record<string, string> = { ...webinarVarsOf(ev, reg), webinar_group_link: await groupLink(admin, ev), webinar_common_link: await commonLink(admin, ev), ...(await nextVars(admin, ev)) }
  return {
    eventId: String(ev.id),
    vars,
    detail: `${fresh ? 'Registered' : 'Already registered'} for “${ev.title}” on ${niceDate(ev.event_date)} ${niceTime(hm(ev.start_time))}: ${vars.webinar_short_link || vars.webinar_join_link}`,
  }
}

/** a webinar's lead category (its Lead categories tab): minimum minutes attended; min null = Not joined */
type WebinarCat = { key: string; name: string; min: number | null }
const DEFAULT_CATS: WebinarCat[] = [
  { key: 'super_hot', name: 'Super Hot', min: 90 },
  { key: 'hot', name: 'Hot', min: 60 },
  { key: 'warm', name: 'Warm', min: 30 },
  { key: 'cold', name: 'Cold', min: 1 },
  { key: 'not_joined', name: 'Not joined', min: null },
]
/**
 * The lead's category by the minutes they attended: the highest category whose minimum they reach; joined but under
 * the lowest → the lowest; didn't join → Not joined (minutes only, for now).
 */
function categorize(cats: WebinarCat[], attended: boolean, minutes: number): WebinarCat {
  const joined = cats.filter((c) => c.min != null).sort((a, b) => Number(b.min) - Number(a.min))
  const none = cats.find((c) => c.min == null) ?? { key: 'not_joined', name: 'Not joined', min: null }
  if (!attended) return none
  return joined.find((c) => minutes >= Number(c.min)) ?? joined[joined.length - 1] ?? none
}

/** Get webinar analytics: the lead's attendance, Q&A, chat and polls on the webinar date → their category (kept on the registration) */
export async function webinarAnalytics(admin: SupabaseClient, run: Run, wf: Row, state: NonNullable<Run['state']>) {
  if (!run.lead_id) throw new Error('No lead: the analytics are the lead’s.')
  const ev = await runEvent(admin, run, wf, state)
  if (!ev) throw new Error('No webinar date for this lead: register them first or start from a Before / After webinar trigger.')
  const { data: lead } = await admin.from('leads').select('email').eq('id', run.lead_id).maybeSingle()
  const email = String(lead?.email ?? '').trim().toLowerCase()
  const who = email ? `lead_id.eq.${run.lead_id},email.eq.${email}` : `lead_id.eq.${run.lead_id}`
  const [{ data: att }, { data: com }] = await Promise.all([
    admin.from('zoom_attendance').select('minutes, join_time, leave_time').eq('event_id', String(ev.id)).or(who),
    admin.from('zoom_comments').select('kind').eq('event_id', String(ev.id)).or(who),
  ])
  const rows = (att ?? []) as { minutes: number | null; join_time: string | null; leave_time: string | null }[]
  const minutes = rows.reduce((n, r) => n + (Number(r.minutes) || 0), 0)
  const toMin = (t: unknown) => {
    const [h, m] = hm(t).split(':').map(Number)
    return h * 60 + m
  }
  const duration = Math.max(1, toMin(ev.end_time ?? ev.start_time) - toMin(ev.start_time))
  const percent = Math.min(100, Math.round((minutes / duration) * 100))
  const kinds = ((com ?? []) as { kind: string }[]).map((c) => c.kind)
  const questions = kinds.filter((k) => k === 'qa').length
  const chats = kinds.filter((k) => k === 'chat').length
  const polls = kinds.filter((k) => k === 'poll').length
  const attended = rows.length > 0
  const { data: wb } = ev.webinar_id ? await admin.from('webinars').select('categories').eq('id', String(ev.webinar_id)).maybeSingle() : { data: null }
  const cats = Array.isArray(wb?.categories) && wb.categories.length ? (wb.categories as WebinarCat[]) : DEFAULT_CATS
  const cat = categorize(cats, attended, minutes)
  const joined = rows.map((r) => r.join_time).filter(Boolean).sort()[0] ?? null
  if (ev.webinar_id)
    await admin
      .from('webinar_registrations')
      .upsert(
        { tenant_id: run.tenant_id, webinar_id: ev.webinar_id, event_id: ev.id, lead_id: run.lead_id, category: cat.key, category_name: cat.name, attended_minutes: minutes, categorized_at: new Date().toISOString() },
        { onConflict: 'event_id,lead_id' },
      )
  await admin.from('lead_activities').insert({
    tenant_id: run.tenant_id,
    lead_id: run.lead_id,
    kind: 'note',
    note: `Webinar “${ev.title}” (${niceDate(String(ev.event_date))}): ${cat.name} · ${attended ? `attended ${minutes} min (${percent}%)` : 'didn’t join'}${questions ? ` · ${questions} question${questions > 1 ? 's' : ''}` : ''}${chats ? ` · ${chats} chat` : ''}${polls ? ` · ${polls} poll answer${polls > 1 ? 's' : ''}` : ''}`,
  })
  const vars: Record<string, string> = {
    webinar_category: cat.name,
    webinar_category_key: cat.key,
    webinar_attended: attended ? 'Yes' : 'No',
    webinar_minutes: String(minutes),
    webinar_attended_percent: String(percent),
    webinar_questions: String(questions),
    webinar_chats: String(chats),
    webinar_polls: String(polls),
    webinar_joined_at: joined ? (() => {
      const p = istParts(Date.parse(joined))
      return `${p.date} ${p.time}`
    })() : '',
  }
  return { vars, detail: `${cat.name}: ${attended ? `attended ${minutes} of ${duration} min (${percent}%)` : 'didn’t join'} · ${questions} Q&A · ${chats} chat · ${polls} poll` }
}

/** Bulk WhatsApp: the moment its times count from */
export const WEEK_MS = 7 * 24 * 60 * 60_000
const weekMin = (day: unknown, time: unknown) => {
  const [h, m] = String(time || '00:00').split(':').map(Number)
  return (Number(day) || 0) * 1440 + (h || 0) * 60 + (m || 0)
}
/** a weekly session's message: minutes from the session (its day & time in the week up to it; up to 12 hours after it counts as after) */
export function weeklyRowMin(r: Record<string, unknown>, d: Record<string, unknown>) {
  const off = (((weekMin(r.wday ?? d.week_day, r.wtime || d.week_time) - weekMin(d.week_day, d.week_time)) % 10080) + 10080) % 10080
  return off <= 720 ? off : off - 10080
}
/** the next weekly session (ms, UTC) whose last message (lastMin from it) is still ahead; the day and time are India time */
export function nextWeekly(d: Record<string, unknown>, lastMin: number) {
  const now = Date.now()
  const ist = new Date(now + 330 * 60_000)
  // this week's Sunday 00:00 India time
  const sunday = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate() - ist.getUTCDay()) - 330 * 60_000
  let s = sunday + weekMin(d.week_day, d.week_time) * 60_000 - WEEK_MS
  while (s + lastMin * 60_000 < now - 60_000) s += WEEK_MS
  return s
}

export async function bulkBase(admin: SupabaseClient, run: Run, wf: Record<string, unknown>, d: Record<string, unknown>, ctx: Ctx): Promise<number> {
  const ist = (date: string, time: string | null) => Date.parse(`${date}T${(time ?? '00:00').slice(0, 5)}:00+05:30`)
  if (d.anchor === 'event') {
    let eventId = (wf.event_id as string | null) ?? null
    if (!eventId && wf.funnel_id) {
      const { data: f } = await admin.from('funnels').select('event_id').eq('id', wf.funnel_id).maybeSingle()
      eventId = f?.event_id ?? null
    }
    const { data: ev } = eventId ? await admin.from('events').select('event_date, start_time').eq('id', eventId).maybeSingle() : { data: null }
    if (!ev?.event_date) throw new Error('This workflow has no webinar / event to count the times from.')
    return ist(ev.event_date, ev.start_time)
  }
  if (d.anchor === 'meeting') {
    const { data: m } = run.lead_id
      ? await admin.from('meetings').select('meeting_date, start_time').eq('lead_id', run.lead_id).neq('status', 'cancelled').order('created_at', { ascending: false }).limit(1).maybeSingle()
      : { data: null }
    if (!m?.meeting_date) throw new Error(run.lead_id ? 'The lead has no meeting to count the times from.' : 'No lead, so no meeting to count the times from (pick a field instead).')
    return ist(m.meeting_date, m.start_time)
  }
  if (d.anchor === 'var') {
    const key = String(d.anchor_var ?? '')
    let raw: unknown = ctx.vars[key]
    if (raw == null || raw === '') {
      // a webhook field kept on the submission
      let sent: Record<string, unknown> = (run.is_test ? run.test_data : run.payload) ?? {}
      const subId = run.submission_id ?? run.state?.sub ?? null
      if (!run.is_test && !run.payload && subId) {
        const { data: sub } = await admin.from('lead_submissions').select('data').eq('id', subId).maybeSingle()
        sent = (sub?.data ?? {}) as Record<string, unknown>
      }
      raw = sent[key] ?? Object.entries(sent).find(([k]) => varKey(k) === key)?.[1]
    }
    const t = parseWhen(raw)
    if (t == null) {
      // a webinar date-time with nothing behind it: say why and what to pick instead
      if (!raw && key.includes('webinar_'))
        throw new Error(
          `"${key}" is empty for this run: it has no webinar date (a "Before / After a webinar" trigger or a "Register for webinar" step gives it). Pick "Fixed date and time" or "The start" in Times count from, or start it from the webinar.`,
        )
      throw new Error(`"${key}" has no readable date-time to count the times from${raw ? ` (got "${String(raw).slice(0, 40)}")` : ''}.`)
    }
    return t
  }
  return new Date(run.created_at).getTime()
}

export const fill = (s: string, vars: Record<string, string>) => s.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_, k) => varValue(vars, k))

/**
 * {{x}} as is; {{x_date}} / {{x_time}} / {{x_datetime}} of a field x holding a date / date-time / time, in India time:
 * "29 Oct 2026" / "4:00 pm" / "29 Oct 2026, 4:00 pm" (a date only: no time; a time only: no date)
 */
export function varValue(vars: Record<string, string>, k: string): string {
  if (vars[k] != null) return String(vars[k])
  const m = k.match(/^(.+)_(date|time|datetime)$/)
  if (!m || vars[m[1]] == null) return ''
  const w = readWhen(vars[m[1]])
  if (!w) return ''
  const date = w.date ? niceDate(w.date) : ''
  const time = w.time ? niceTime(w.time) : ''
  if (m[2] === 'date') return date
  if (m[2] === 'time') return time
  return [date, time].filter(Boolean).join(', ')
}

/** a date (YYYY-MM-DD) and / or a time (HH:MM), India time, from what a form / webhook / step sent */
function readWhen(raw: unknown): { date: string | null; time: string | null } | null {
  const v = String(raw ?? '').trim()
  if (!v) return null
  // a time alone: 16:00 / 4:00 pm / 4 pm
  let m = v.match(/^(\d{1,2})(?::(\d{2}))?(?::\d{2})?\s*([ap])?\.?\s*m?\.?$/i)
  if (m && (m[2] != null || m[3])) {
    let h = Number(m[1])
    if (m[3]) h = (h % 12) + (m[3].toLowerCase() === 'p' ? 12 : 0)
    return h < 24 ? { date: null, time: `${String(h).padStart(2, '0')}:${m[2] ?? '00'}` } : null
  }
  // 29/10/2026 or 29-10-2026 (day first), with an optional time
  m = v.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})(?:[ ,T]+(.+))?$/)
  if (m) {
    const date = `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`
    const t = m[4] ? readWhen(m[4])?.time ?? null : null
    return { date, time: t }
  }
  // a date alone
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return { date: v, time: null }
  // a date with a time, with or without a zone (no zone: India time)
  m = v.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{1,2}:\d{2}(?::\d{2})?\s*[ap]\.?m\.?)$/i)
  if (m) return { date: m[1], time: readWhen(m[2])?.time ?? null }
  const t = parseWhen(v)
  return t == null ? null : istParts(t)
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
/** 2026-10-29 → 29 Oct 2026 */
export const niceDate = (d: string) => {
  const [y, mo, dd] = d.split('-').map(Number)
  return `${dd} ${MONTHS[mo - 1]} ${y}`
}
/** 16:00 → 4:00 pm */
export const niceTime = (hm: string) => {
  const [h, mi] = hm.split(':').map(Number)
  return `${h % 12 === 0 ? 12 : h % 12}:${String(mi).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`
}

/** 98XXXXXXXX / +91 98XXX XXXXX / 091... → 9198XXXXXXXX (WATI wants the country code, no +) */
export function waNumber(raw: string | null | undefined) {
  let d = (raw ?? '').replace(/\D/g, '')
  if (d.startsWith('00')) d = d.slice(2)
  if (d.length === 11 && d.startsWith('0')) d = d.slice(1)
  if (d.length === 10) d = `91${d}`
  return d.length >= 11 ? d : null
}

export async function sendWhatsApp(admin: SupabaseClient, run: Run, workflowName: string, d: Record<string, unknown>, ctx: Ctx) {
  const template = String(d.template ?? '').trim()
  if (!template) throw new Error('No template picked. A free message can only go to someone who wrote to you in the last 24 hours — pick an approved template.')

  // who it goes to
  let to: string | null
  if (d.to === 'team') {
    const { data: m } = d.member_id ? await admin.from('tenant_members').select('user_id').eq('id', String(d.member_id)).maybeSingle() : { data: null }
    const { data: p } = m?.user_id ? await admin.from('profiles').select('phone').eq('id', m.user_id).maybeSingle() : { data: null }
    to = waNumber(p?.phone)
    if (!to) throw new Error('The team member has no phone number on their profile.')
  } else if (d.to === 'custom') {
    to = waNumber(String(d.custom_phone ?? ''))
    if (!to) throw new Error('The custom number is not a valid 10-digit number.')
  } else {
    to = waNumber(ctx.leadPhone)
    if (!to) throw new Error('The lead has no valid phone number.')
  }

  // kept in WhatsApp logs (System Connections → WhatsApp → Logs), sent or failed
  const logRow = {
    tenant_id: run.tenant_id,
    direction: 'out',
    phone: to,
    lead_id: !d.to || d.to === 'lead' ? run.lead_id : null,
    template,
    source: 'workflow',
    workflow_id: run.workflow_id,
    run_id: run.id,
  }
  try {
    return await sendTemplate(admin, run, d, ctx, to, template, workflowName, logRow)
  } catch (e) {
    if (!run.is_test) await admin.from('whatsapp_logs').insert({ ...logRow, status: 'failed', error: (e as Error).message.slice(0, 300) })
    throw e
  }
}

async function sendTemplate(
  admin: SupabaseClient,
  run: Run,
  d: Record<string, unknown>,
  ctx: Ctx,
  to: string,
  template: string,
  workflowName: string,
  logRow: Record<string, unknown>,
) {
  // the WhatsApp account picked on the step (WATI or Interakt); none = the workspace's default account
  const acc = await waAccount(admin, ctx.tenantId, d.wa_account)
  const cfg = acc.cfg
  // on the caller's row too, so a failed send is logged on this account
  logRow.account_id = acc.id
  // Templates → Replace image / video: the template's header link set for this account wins over the step's own (one place, every send)
  const { data: link } = await admin.from('wa_template_media_links').select('media_url').eq('account_id', acc.id).eq('template', template).maybeSingle()
  if (link?.media_url && (cfg.vendor === 'hellorix' || cfg.vendor === 'wati')) d = { ...d, params: { ...((d.params ?? {}) as Record<string, string>), header_url: link.media_url } }
  // HelloRix, no link and the step gave no file: the template's own sample (copied into wa-media), else HelloRix refuses it
  else if (cfg.vendor === 'hellorix' && !String(((d.params ?? {}) as Record<string, string>).header_url ?? '').trim()) {
    const { data: sample } = await admin.from('wa_template_samples').select('media_url').eq('tenant_id', ctx.tenantId).eq('template', template).maybeSingle()
    if (sample?.media_url) d = { ...d, params: { ...((d.params ?? {}) as Record<string, string>), header_url: String(sample.media_url) } }
  }
  // Interakt: the template's {{1}}, {{2}}… from the step's values (same as WhatsApp campaigns)
  // HelloRix: the template's {{1}}, {{2}}… from the step's values; delivered / read / replies come by its webhook (HelloRix → Settings → Webhooks)
  if (cfg.vendor === 'hellorix') {
    const values = Object.fromEntries(Object.entries((d.params ?? {}) as Record<string, string>).map(([k, v]) => [k, fill(String(v ?? ''), ctx.vars).trim() || '-']))
    const sent = await hellorixSend(cfg, to, template, values, { language: d.template_language ? String(d.template_language) : undefined, reference: run.workflow_id ? `workflow:${run.workflow_id}` : undefined })
    const text = sent.text || fill(String(d.template_body ?? ''), { ...ctx.vars, ...values })
    if (!run.is_test) await admin.from('whatsapp_logs').insert({ ...logRow, body: text, params: values, status: 'sent', wati_id: sent.id })
    if (run.lead_id && (!d.to || d.to === 'lead')) {
      await admin.from('lead_messages').insert({ tenant_id: run.tenant_id, lead_id: run.lead_id, channel: 'whatsapp', title: template, body: text, via: 'workflow' })
    }
    return `Sent "${template}" to +${to} (HelloRix)`
  }
  if (cfg.vendor === 'interakt') {
    const values = Object.fromEntries(Object.entries((d.params ?? {}) as Record<string, string>).map(([k, v]) => [k, fill(String(v ?? ''), ctx.vars).trim() || '-']))
    const sent = await interaktSend(cfg, to, template, values, `workflow:${run.workflow_id}`)
    if (!run.is_test) await admin.from('whatsapp_logs').insert({ ...logRow, body: sent.text, params: values, status: 'sent', wati_id: sent.id })
    if (run.lead_id && (!d.to || d.to === 'lead')) {
      await admin.from('lead_messages').insert({ tenant_id: run.tenant_id, lead_id: run.lead_id, channel: 'whatsapp', title: template, body: sent.text, via: 'workflow' })
    }
    return `Sent "${template}" to +${to} (Interakt)`
  }
  if (cfg.vendor !== 'wati') throw new Error('This WhatsApp connection can\'t send from workflows (only WATI, Interakt or HelloRix).')
  const base = (cfg.api_endpoint ?? '').trim().replace(/\/+$/, '').replace(/\/api\/v\d.*$/, '')
  const token = (cfg.access_token ?? '').trim().replace(/^Bearer\s+/i, '')
  if (!/^https:\/\/[^/]+\/\w+/.test(base) || !token) throw new Error('The WATI API endpoint or access token is missing (System Connections).')

  const params = (d.params ?? {}) as Record<string, string>
  const parameters = Object.entries(params).map(([name, value]) => ({ name, value: fill(String(value ?? ''), ctx.vars).trim() || '-' }))
  const broadcast = `bizdock_${workflowName}`.replace(/[^a-zA-Z0-9_]+/g, '_').slice(0, 60)

  const res = await fetch(`${base}/api/v1/sendTemplateMessage?whatsappNumber=${to}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({ template_name: template, broadcast_name: broadcast, parameters }),
  })
  const text = await res.text()
  let out: Record<string, unknown> = {}
  try {
    out = text ? JSON.parse(text) : {}
  } catch {
    out = { info: text.slice(0, 300) }
  }
  if (res.status === 401 || res.status === 403) throw new Error('WATI refused the access token.')
  if (!res.ok || out.result === false) {
    const why = out.info ?? out.message ?? out.error ?? out.raw
    throw new Error(
      why
        ? `WATI: ${String(why)}`
        : `WATI rejected the message (${res.status}): check the template "${template}" is approved, its variables are filled, and +${to} is on WhatsApp.`,
    )
  }

  const body = fill(String(d.template_body ?? d.message ?? ''), { ...ctx.vars, ...Object.fromEntries(parameters.map((p) => [p.name, p.value])) })
  if (!run.is_test)
    await admin.from('whatsapp_logs').insert({
      ...logRow,
      body,
      params: Object.fromEntries(parameters.map((p) => [p.name, p.value])),
      status: 'sent',
      wati_id: out.local_message_id ? String(out.local_message_id) : null,
    })
  // keep a copy on the lead (WhatsApp tab)
  if (run.lead_id && (!d.to || d.to === 'lead')) {
    await admin.from('lead_messages').insert({ tenant_id: run.tenant_id, lead_id: run.lead_id, channel: 'whatsapp', title: template, body, via: 'workflow' })
  }
  return `Sent "${template}" to +${to}`
}

