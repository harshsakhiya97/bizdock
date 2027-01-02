// zoom: the workspace's Zoom accounts (Server-to-Server OAuth apps, or connected with Zoom through BizDock's app — zoom-oauth).
//
// From the database (header x-cron-secret):
//   { action: 'sync', kind: 'meeting' | 'event', id }       create / move the Zoom meeting (or webinar) of a CRM meeting / calendar event
//   { action: 'delete', account, zoom_id, kind, clear?, clear_event? }   remove it from Zoom (and clear it on the row)
//   { action: 'cron' }                                        pull attendance / Q&A / chat for everything that has ended
//   { action: 'rec_find' }                                    find the cloud recordings of what ended (→ meeting_recordings)
//   { action: 'rec_work' }                                    copy recordings into storage, then transcript + summary (Gemini)
//   { action: 'drive' }                                       recordings of Zoom accounts that save to Google Drive (config.drive_id) → that Drive;
//                                                             with config.zoom_delete_after_drive, then to Zoom's trash
//   { action: 'create_adhoc', tenant_id, account?, topic, start, duration }   workflow step (no lead) → { id, join_url, password, start_url }
//   { action: 'book_meeting', meeting_id, account?, topic? }  workflow step: the Zoom meeting of a CRM meeting it just added
//   { action: 'register', event_id, email?, first_name, last_name?, phone }   workflow step (Register for webinar): a registrant of the date's
//                                                             Zoom meeting (no email → <phone>@noemail.bizdock.in) → { registrant_id, join_url }
// From the app (the caller's login decides what they may do):
//   { action: 'test', id }                                    check an account's keys (Settings & integrations)
//   { action: 'pull', kind, id }                              fetch attendance / comments now
//   { action: 'start', kind, id }                             Join as the host: a fresh start link (+ the account's host key)
//   { action: 'sync', kind, id }                              retry creating the Zoom meeting
//   { action: 'past_list', integration_id, zoom_meeting_id }  Auto-import: that meeting ID's cloud recordings of the last 60 days
//   { action: 'past_import', integration_id, zoom_meeting_id, uuids }  import the picked ones (like the webhook)
//   { action: 'link_check', id }                              a meeting with a pasted Zoom link: find its cloud recording on the
//                                                             workspace's Zoom accounts (that meeting ID, that day) and attach it
//   { action: 'tm_link', id } + x-cron-secret                 a recording's video link for TagMango (7 days; Batches upload)
//   { action: 'rec_ai', id, copy? }                           make a recording's transcript / summary again (and copy again)
//   { action: 'rec_play', id }                                a recording's player / download links (6 hours): BizDock Drive for
//                                                             workspaces with the 'rec-drive-player' flag, else BizDock's storage
//
// Anyone with the link (no login):
//   { action: 'watch', tenant_id, zoom_id }                    a meeting's / webinar's recording → { title, recorded_at, duration_sec, video_url, audio_url, summary, transcript }
//                                                             (links valid 6 hours) — <app>/zoom/<meeting-id>
//   GET ?play=<signed token>                                   the player's stream (Range requests): BizDock Drive, else Zoom while
//                                                             the Drive copy is pending (only links made by rec_play / watch)
// Workspace flags (tenants.extra_pages): 'rec-drive-player' = play from BizDock Drive; 'rec-no-storage' = new Zoom recordings
// aren't copied into BizDock's storage (the AI reads the audio from Zoom / BizDock Drive).
// Keys never reach the browser. Times are India time.
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2.49.4'
import { platformSecret } from '../_shared/platform-secret.ts'
import { drive, ensureFolder, googleToken, platformDriveToken, uploadSession, uploadStatus } from '../_shared/google.ts'

// deno-lint-ignore no-explicit-any
type Db = SupabaseClient<any, any, any>
/** a connection the caller may manage (row security: System Connections), read with its keys by the server (the browser can't read keys) */
// deno-lint-ignore no-explicit-any
async function ownRow(asCaller: Db, admin: Db, id: string, provider: string, cols: string): Promise<{ data: any }> {
  const { data: ok } = await asCaller.from('integrations').select('id').eq('id', id).eq('provider', provider).maybeSingle()
  if (!ok) return { data: null }
  const { data } = await admin.from('integrations').select(cols).eq('id', (ok as { id: string }).id).maybeSingle()
  return { data }
}

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-secret',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
const fail = (message: string, status = 400) => json({ error: message }, status)

type Account = {
  id: string
  tenant_id: string
  name: string
  account_id: string
  client_id: string
  client_secret: string
  host_email: string | null
  cloud_record: boolean
  /** connected with Zoom (BizDock's app): its tokens are in zoom_oauth_tokens */
  oauth: boolean
}
type Row = Record<string, unknown>

class ZoomError extends Error {
  constructor(message: string, public status = 0, public code = 0) {
    super(message)
  }
}

// ---------------- Zoom API ----------------
const tokens = new Map<string, { token: string; until: number }>()

async function tokenFor(a: Account): Promise<string> {
  const hit = tokens.get(a.id)
  if (hit && hit.until > Date.now() + 60_000) return hit.token
  if (a.oauth) return oauthToken(a)
  const res = await fetch(`https://zoom.us/oauth/token?grant_type=account_credentials&account_id=${encodeURIComponent(a.account_id.trim())}`, {
    method: 'POST',
    headers: { Authorization: `Basic ${btoa(`${a.client_id.trim()}:${a.client_secret.trim()}`)}` },
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok || !body.access_token) throw new ZoomError(`Zoom login failed: ${body.reason ?? body.error ?? res.status}. Check the Account ID, Client ID and Client secret.`, res.status)
  tokens.set(a.id, { token: body.access_token, until: Date.now() + (Number(body.expires_in) || 3600) * 1000 })
  return body.access_token
}

/**
 * A connected-with-Zoom account's token: the saved one while it lasts, else renewed with its refresh key (which Zoom
 * replaces each time; if another call renewed it meanwhile, that one is used). Removed from Zoom → "Reconnect".
 */
async function oauthToken(a: Account): Promise<string> {
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })
  const read = async () => (await db.from('zoom_oauth_tokens').select('*').eq('integration_id', a.id).maybeSingle()).data as { access_token: string; refresh_token: string; expires_at: string } | null
  const keep = (t: { access_token: string; expires_at: string }) => {
    tokens.set(a.id, { token: t.access_token, until: Date.parse(t.expires_at) })
    return t.access_token
  }
  const reconnect = async (why: string) => {
    const msg = `Zoom connection lost (${why}): press Reconnect in System Connections.`
    await db.from('integrations').update({ status: 'error', last_error: msg }).eq('id', a.id)
    return new ZoomError(msg, 401)
  }
  const t = await read()
  if (!t) throw await reconnect('no login saved')
  if (Date.parse(t.expires_at) > Date.now() + 60_000) return keep(t)
  const id = await platformSecret(db, 'ZOOM_OAUTH_CLIENT_ID')
  const secret = await platformSecret(db, 'ZOOM_OAUTH_CLIENT_SECRET')
  const res = await fetch(`https://zoom.us/oauth/token?grant_type=refresh_token&refresh_token=${encodeURIComponent(t.refresh_token)}`, {
    method: 'POST',
    headers: { Authorization: `Basic ${btoa(`${id}:${secret}`)}` },
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok || !body.access_token) {
    // renewed by another call in the meantime?
    const now = await read()
    if (now && now.refresh_token !== t.refresh_token && Date.parse(now.expires_at) > Date.now() + 60_000) return keep(now)
    throw await reconnect(String(body.reason ?? body.error ?? res.status))
  }
  const next = { access_token: String(body.access_token), refresh_token: String(body.refresh_token ?? t.refresh_token), expires_at: new Date(Date.now() + (Number(body.expires_in) || 3600) * 1000).toISOString() }
  await db.from('zoom_oauth_tokens').update({ ...next, scope: body.scope ?? null, updated_at: new Date().toISOString() }).eq('integration_id', a.id).eq('refresh_token', t.refresh_token)
  return keep(next)
}

async function zoom(a: Account, method: string, path: string, payload?: unknown) {
  const res = await fetch(`https://api.zoom.us/v2${path}`, {
    method,
    headers: { Authorization: `Bearer ${await tokenFor(a)}`, ...(payload ? { 'Content-Type': 'application/json' } : {}) },
    body: payload ? JSON.stringify(payload) : undefined,
  })
  if (res.status === 204) return {}
  const text = await res.text()
  let body: Row = {}
  try {
    body = text ? JSON.parse(text) : {}
  } catch {
    body = { message: text }
  }
  if (!res.ok) throw new ZoomError(String(body.message ?? `Zoom error ${res.status}`), res.status, Number(body.code) || 0)
  return body
}

/** every page of a Zoom list */
async function zoomAll(a: Account, path: string, key: string) {
  const out: Row[] = []
  let next = ''
  for (let i = 0; i < 20; i++) {
    const sep = path.includes('?') ? '&' : '?'
    const page = await zoom(a, 'GET', `${path}${sep}page_size=300${next ? `&next_page_token=${encodeURIComponent(next)}` : ''}`)
    out.push(...((page[key] as Row[]) ?? []))
    next = String(page.next_page_token ?? '')
    if (!next) break
  }
  return out
}

/** a lead without an email is registered on Zoom as <phone>@noemail.bizdock.in */
const placeholderEmail = (phone: unknown) => {
  let d = String(phone ?? '').replace(/\D/g, '')
  if (d.startsWith('00')) d = d.slice(2)
  if (d.length === 11 && d.startsWith('0')) d = d.slice(1)
  if (d.length === 10) d = `91${d}`
  return d.length >= 11 ? `${d}@noemail.bizdock.in` : ''
}
/**
 * "Who joins each date?" = Day 1's people only / + new registrations: a registrant onto the webinar's later dates too. One Zoom call per Zoom
 * meeting: a recurring meeting's dates go together, with all their occurrence ids (Zoom allows only 3 registrations a
 * day per person per meeting, so one call a date would stop after 3). The dates of a meeting share its join link.
 */
async function copyDay1(admin: SupabaseClient, d: { tenant_id: string; webinar_id: string; lead_id: string; event_ids: string[] }) {
  const { data: lead } = await admin.from('leads').select('first_name, last_name, email, phone').eq('id', d.lead_id).maybeSingle()
  if (!lead) throw new Error('Lead not found.')
  let email = String(lead.email ?? '').trim().toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) email = placeholderEmail(lead.phone)
  if (!email) throw new Error('The lead has no email or phone: Zoom needs one to register them.')
  const body: Row = {
    email,
    first_name: String(lead.first_name ?? '').trim().slice(0, 64) || 'Guest',
    last_name: String(lead.last_name ?? '').trim().slice(0, 64) || '-',
    phone: String(lead.phone ?? '').trim() || '-',
  }
  const { data: evs } = await admin.from('events').select('id, title, event_date, zoom_webinar_id, zoom_occurrence_id, zoom_kind, zoom_account_id').in('id', d.event_ids)
  const groups = new Map<string, Row[]>()
  for (const e of (evs ?? []) as Row[]) {
    const k = `${e.zoom_account_id}|${e.zoom_kind}|${e.zoom_webinar_id}`
    groups.set(k, [...(groups.get(k) ?? []), e])
  }
  const added: Row[] = []
  const errors: string[] = []
  for (const list of groups.values()) {
    const e0 = list[0]
    const acc = await loadAccount(admin, e0.zoom_account_id)
    if (!acc) {
      errors.push('The webinar’s Zoom account was removed or switched off.')
      continue
    }
    const occs = list.map((e) => String(e.zoom_occurrence_id ?? '')).filter(Boolean)
    const q = occs.length ? `?occurrence_ids=${encodeURIComponent(occs.join(','))}` : ''
    try {
      const r = await zoom(acc, 'POST', `/${e0.zoom_kind === 'webinar' ? 'webinars' : 'meetings'}/${e0.zoom_webinar_id}/registrants${q}`, body)
      if (!r.join_url) throw new Error('Zoom gave no join link for the registration.')
      const rows = list.map((e) => ({ tenant_id: d.tenant_id, webinar_id: d.webinar_id, event_id: e.id, lead_id: d.lead_id, registrant_id: String(r.registrant_id ?? r.id ?? '') || null, join_url: String(r.join_url) }))
      const { error } = await admin.from('webinar_registrations').upsert(rows, { onConflict: 'event_id,lead_id', ignoreDuplicates: true })
      if (error) throw new Error(error.message)
      added.push(...list)
    } catch (e) {
      errors.push((e as Error).message)
    }
  }
  if (added.length) {
    const days = added
      .map((e) => String(e.event_date))
      .sort()
      .map((x) => new Date(`${x}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' }))
    await admin.from('lead_activities').insert({
      tenant_id: d.tenant_id,
      lead_id: d.lead_id,
      kind: 'note',
      note: `Registered for the later dates of the webinar “${String(added[0].title ?? '')}” too: ${days.join(', ')}`,
    })
  }
  if (errors.length) throw new Error(errors.join(' · '))
  return { added: added.length }
}

/** a person registered on one webinar date in Zoom (the date's occurrence on a recurring meeting) → their own join link */
async function registerOn(acc: Account, ev: Row, p: { email?: unknown; first_name?: unknown; last_name?: unknown; phone?: unknown }) {
  let email = String(p.email ?? '').trim().toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) email = placeholderEmail(p.phone)
  if (!email) throw new Error('No email or phone: Zoom needs one to register them.')
  const body: Row = {
    email,
    first_name: String(p.first_name ?? '').trim().slice(0, 64) || 'Guest',
    last_name: String(p.last_name ?? '').trim().slice(0, 64) || '-',
    phone: String(p.phone ?? '').trim() || '-',
  }
  const occ = ev.zoom_occurrence_id ? `?occurrence_ids=${encodeURIComponent(String(ev.zoom_occurrence_id))}` : ''
  const r = await zoom(acc, 'POST', `/${ev.zoom_kind === 'webinar' ? 'webinars' : 'meetings'}/${ev.zoom_webinar_id}/registrants${occ}`, body)
  if (!r.join_url) throw new Error('Zoom gave no join link for the registration.')
  return { registrant_id: String(r.registrant_id ?? r.id ?? ''), join_url: String(r.join_url) }
}

/**
 * On saving a webinar with participants (an uploaded list / course students): its registration date made on Zoom and
 * everyone registered on it straight away, instead of by the every-minute jobs (up to ~100 s, 5 at a time; the jobs
 * do the rest). Each new registration starts the copy to the later dates ("Who joins each date?").
 */
async function audienceNow(admin: SupabaseClient, w: Row) {
  const deadline = Date.now() + 100_000
  const { data: evId } = await admin.rpc('webinar_reg_event', { p_webinar: w.id })
  if (!evId) return { registered: 0, note: 'no date to register for' }
  // the date's Zoom meeting is made by the database right after saving: wait for it (up to ~45 s)
  let ev: Row | null = null
  while (Date.now() < deadline - 55_000) {
    const { data } = await admin.from('events').select('*').eq('id', String(evId)).maybeSingle()
    ev = data as Row | null
    if (!ev || ev.zoom_webinar_id || ev.zoom_error) break
    await new Promise((r) => setTimeout(r, 2000))
  }
  if (!ev?.zoom_webinar_id) return { registered: 0, note: ev?.zoom_error ? `Zoom: ${ev.zoom_error}` : 'the Zoom meeting is still being made' }
  const acc = await loadAccount(admin, ev.zoom_account_id)
  if (!acc) return { registered: 0, note: 'the webinar’s Zoom account was removed or switched off' }
  // who: the uploaded list's leads, or the active students of its courses
  type P = { id: string; first_name: string | null; last_name: string | null; email: string | null; phone: string | null }
  let people: P[] = []
  if (w.audience === 'csv') {
    const { data } = await admin.from('webinar_audience_people').select('lead:leads!inner(id, first_name, last_name, email, phone, is_archived)').eq('webinar_id', String(w.id)).not('lead_id', 'is', null)
    people = ((data ?? []) as unknown as { lead: P & { is_archived: boolean } }[]).map((x) => x.lead).filter((l) => l && !l.is_archived)
  } else if (w.audience === 'courses' && Array.isArray(w.audience_courses) && w.audience_courses.length) {
    const { data } = await admin
      .from('purchases')
      .select('lead:leads!inner(id, first_name, last_name, email, phone, is_archived)')
      .eq('tenant_id', String(w.tenant_id))
      .eq('status', 'active')
      .in('product_id', w.audience_courses as string[])
      .limit(5000)
    people = ((data ?? []) as unknown as { lead: P & { is_archived: boolean } }[]).map((x) => x.lead).filter((l) => l && !l.is_archived)
    // without the students who also have one of its left-out courses
    const ex = Array.isArray(w.audience_exclude_courses) ? (w.audience_exclude_courses as string[]) : []
    if (ex.length) {
      const out = new Set<string>()
      for (let from = 0; ; from += 1000) {
        const { data: rows } = await admin.from('purchases').select('lead_id').eq('tenant_id', String(w.tenant_id)).eq('status', 'active').in('product_id', ex).order('id').range(from, from + 999)
        for (const r of (rows ?? []) as { lead_id: string | null }[]) if (r.lead_id) out.add(r.lead_id)
        if (!rows || rows.length < 1000) break
      }
      people = people.filter((p) => !out.has(p.id))
    }
  }
  const seen = new Set<string>()
  people = people.filter((p) => (p.email || p.phone) && !seen.has(p.id) && seen.add(p.id))
  // not already on the date (the every-minute jobs leave a webinar alone for 3 minutes after it's saved)
  const { data: have } = await admin.from('webinar_registrations').select('lead_id').eq('event_id', String(ev.id))
  const done = new Set(((have ?? []) as { lead_id: string }[]).map((x) => x.lead_id))
  const todo = people.filter((p) => !done.has(p.id))
  let registered = 0
  const errors: string[] = []
  const via = w.audience === 'csv' ? ' (from its uploaded list)' : ' (a student of its courses)'
  const day = new Date(`${String(ev.event_date)}T00:00:00Z`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' })
  for (let i = 0; i < todo.length && Date.now() < deadline; i += 5) {
    await Promise.all(
      todo.slice(i, i + 5).map(async (p) => {
        try {
          const z = await registerOn(acc, ev!, p)
          const { data: ins } = await admin
            .from('webinar_registrations')
            .upsert({ tenant_id: w.tenant_id, webinar_id: w.id, event_id: ev!.id, lead_id: p.id, registrant_id: z.registrant_id || null, join_url: z.join_url }, { onConflict: 'event_id,lead_id', ignoreDuplicates: true })
            .select('id')
          if (ins?.length) {
            registered++
            await admin.from('lead_activities').insert({ tenant_id: w.tenant_id, lead_id: p.id, kind: 'note', note: `Registered for the webinar “${String(ev!.title)}” on ${day}${via}` })
          }
        } catch (e) {
          errors.push((e as Error).message)
        }
      }),
    )
  }
  return { registered, left: Math.max(0, todo.length - registered - errors.length), errors: errors.slice(0, 3) }
}

const hostOf = (a: Account) => encodeURIComponent((a.host_email ?? '').trim() || 'me')
const hms = (t: string) => (t.length === 5 ? `${t}:00` : t.slice(0, 8))
const minutesBetween = (a: string, b: string) => {
  const [h1, m1] = a.split(':').map(Number)
  const [h2, m2] = b.split(':').map(Number)
  return Math.max(15, h2 * 60 + m2 - (h1 * 60 + m1))
}

// ---------------- create / update / delete ----------------
async function upsertZoom(a: Account, kind: 'meeting' | 'webinar', zoomId: string | null, topic: string, date: string, start: string, end: string | null, registration = false, selfReg = false) {
  const body = {
    topic: topic.slice(0, 200),
    type: kind === 'webinar' ? 5 : 2,
    start_time: `${date}T${hms(start)}`,
    timezone: 'Asia/Kolkata',
    duration: end ? minutesBetween(start, end) : 60,
    settings:
      kind === 'webinar'
        ? {
            auto_recording: a.cloud_record ? 'cloud' : 'none',
            question_and_answer: { enable: true },
            // a webinar of a Webinar business: people are registered by the workflow (approved straight away), each with their own link
            ...(registration ? { approval_type: 0 } : {}),
          }
        : registration
          ? {
              // a date of a webinar (Webinar business): a Zoom meeting with registration required, people registered by the
              // workflow (approved straight away, each with their own link); Zoom's own emails off; other settings Zoom's defaults
              approval_type: 0,
              registrants_email_notification: false,
              registrants_confirmation_email: false,
              auto_recording: a.cloud_record ? 'cloud' : 'none',
            }
          : // a meeting: Zoom's own registration form when "Needs registration" is ticked (Zoom's emails on)
            { join_before_host: true, waiting_room: false, auto_recording: a.cloud_record ? 'cloud' : 'none', ...(kind === 'meeting' ? regSettings(selfReg, false) : {}) },
  }
  /** registration form: first name and email (always), last name and phone required too */
  const questions = async (id: string) => {
    if (kind !== 'meeting' || !registration) return
    try {
      await zoom(a, 'PATCH', `/meetings/${id}/registrants/questions`, {
        questions: [
          { field_name: 'last_name', required: true },
          { field_name: 'phone', required: true },
        ],
      })
    } catch (e) {
      console.log('zoom registrant questions', id, (e as Error).message)
    }
  }
  const base = kind === 'webinar' ? 'webinars' : 'meetings'
  if (zoomId) {
    try {
      await zoom(a, 'PATCH', `/${base}/${zoomId}`, body)
      await questions(zoomId)
      const got = await zoom(a, 'GET', `/${base}/${zoomId}`)
      return { id: zoomId, join_url: String(got.join_url ?? ''), start_url: String(got.start_url ?? ''), password: String(got.password ?? ''), registration_url: String(got.registration_url ?? '') }
    } catch (e) {
      if (!(e instanceof ZoomError) || (e.status !== 404 && e.code !== 3001)) throw e
      // gone in Zoom (or another account) → create a new one
    }
  }
  const made = await zoom(a, 'POST', `/users/${hostOf(a)}/${base}`, body)
  await questions(String(made.id))
  return { id: String(made.id), join_url: String(made.join_url ?? ''), start_url: String(made.start_url ?? ''), password: String(made.password ?? ''), registration_url: String(made.registration_url ?? '') }
}

/** a Zoom account = a System Connections row (integrations, provider 'zoom') */
const toAccount = (r: Row): Account => {
  const c = (r.config ?? {}) as Record<string, string>
  return {
    id: String(r.id),
    tenant_id: String(r.tenant_id),
    name: String(r.label ?? 'Zoom'),
    account_id: c.account_id ?? '',
    client_id: c.client_id ?? '',
    client_secret: c.client_secret ?? '',
    host_email: c.host_email ?? null,
    cloud_record: (c.cloud_record ?? 'Yes') !== 'No',
    oauth: c.auth === 'oauth',
  }
}

async function loadAccount(admin: SupabaseClient, id: unknown): Promise<Account | null> {
  if (!id) return null
  const { data } = await admin.from('integrations').select('*').eq('id', String(id)).eq('provider', 'zoom').maybeSingle()
  if (!data || !data.is_enabled) return null
  return toAccount(data)
}

/** the workspace's default Zoom account (else the first one switched on) */
async function defaultAccount(admin: SupabaseClient, tenantId: string): Promise<Account | null> {
  const { data } = await admin.from('integrations').select('*').eq('tenant_id', tenantId).eq('provider', 'zoom').eq('is_enabled', true).order('connected_at')
  const rows = (data ?? []) as Row[]
  const pick = rows.find((r) => (r.config as Record<string, string>)?.is_default === 'Yes') ?? rows[0]
  return pick ? toAccount(pick) : null
}

async function syncMeeting(admin: SupabaseClient, id: string) {
  const { data: m } = await admin.from('meetings').select('*, lead:leads(first_name, last_name)').eq('id', id).maybeSingle()
  if (!m || !m.zoom_account_id || m.mode !== 'online' || m.status === 'cancelled') return { skipped: true }
  const a = await loadAccount(admin, m.zoom_account_id)
  if (!a) return { skipped: true }
  const who = [m.lead?.first_name, m.lead?.last_name].filter(Boolean).join(' ') || 'guest'
  // a team (internal) meeting: its title
  const topic = m.kind === 'team' ? String(m.title || 'Team meeting') : m.title ? String(m.title) : `Meeting with ${who}`
  if (m.series_id) return await syncSeries(admin, a, m, topic)
  try {
    const z = await upsertZoom(a, 'meeting', m.zoom_meeting_id, topic, m.meeting_date, m.start_time, m.end_time, false, !!m.needs_registration)
    await putQuestions(a, z.id, m)
    await admin
      .from('meetings')
      .update({ zoom_meeting_id: z.id, link: z.join_url || m.link, zoom_start_url: z.start_url, zoom_password: z.password, zoom_registration_url: m.needs_registration ? z.registration_url || null : null, zoom_error: null, zoom_pull_count: 0, zoom_pulled_at: null })
      .eq('id', id)
    return { ok: true, zoom_id: z.id }
  } catch (e) {
    await admin.from('meetings').update({ zoom_error: (e as Error).message }).eq('id', id)
    return { error: (e as Error).message }
  }
}

// ---------------- recurring meetings (a series on one Zoom recurring meeting) ----------------
const istDay = (iso: string) => new Date(Date.parse(iso) + 330 * 60_000).toISOString().slice(0, 10)
/** a Zoom meeting UUID in a URL path (Zoom: double-encode one that starts with "/" or has "//") */
const uuidPath = (u: string) => (u.startsWith('/') || u.includes('//') ? encodeURIComponent(encodeURIComponent(u)) : encodeURIComponent(u))

/** Zoom's occurrences of the recurring meeting → each session row gets its occurrence id (matched by India date) */
async function mapOccurrences(admin: SupabaseClient, a: Account, zoomId: string, seriesId: string) {
  const got = await zoom(a, 'GET', `/meetings/${zoomId}?show_previous_occurrences=true`)
  const byDay = new Map<string, string>()
  for (const o of (got.occurrences as Row[]) ?? []) if (o.start_time && o.occurrence_id) byDay.set(istDay(String(o.start_time)), String(o.occurrence_id))
  const { data: rows } = await admin.from('meetings').select('id, meeting_date, zoom_occurrence_id').eq('series_id', seriesId)
  for (const r of (rows ?? []) as Row[]) {
    const occ = byDay.get(String(r.meeting_date)) ?? null
    if (occ && occ !== r.zoom_occurrence_id) await admin.from('meetings').update({ zoom_occurrence_id: occ }).eq('id', String(r.id))
  }
  return got
}

/** the settings of a meeting with Zoom's own registration (people register for the session they pick), or without */
const regSettings = (on: boolean, recurring: boolean) =>
  on ? { approval_type: 0, ...(recurring ? { registration_type: 2 } : {}) } : { approval_type: 2 }

/** the meeting's registration questions → Zoom's registration form (custom questions: short text / single choice) */
async function putQuestions(a: Account, zoomId: string, m: Row) {
  if (!m.needs_registration) return
  const all = ((m.reg_questions as Row[]) ?? []).filter((q) => String(q.title ?? '').trim())
  // Zoom's own fields (city, phone …); last name is always asked, required
  const ZOOM_FIELDS = ['address', 'city', 'country', 'zip', 'state', 'phone', 'industry', 'org', 'job_title', 'purchasing_time_frame', 'role_in_purchase_process', 'no_of_employees', 'comments']
  const fields = new Map<string, boolean>([['last_name', true]])
  for (const q of all) if (ZOOM_FIELDS.includes(String(q.field ?? ''))) fields.set(String(q.field), !!q.required)
  const qs = all.filter((q) => !ZOOM_FIELDS.includes(String(q.field ?? '')))
  await zoom(a, 'PATCH', `/meetings/${zoomId}/registrants/questions`, {
    questions: [...fields].map(([field_name, required]) => ({ field_name, required })),
    custom_questions: qs.map((q) => ({
      title: String(q.title).trim().slice(0, 300),
      type: q.type === 'single' ? 'single' : 'short',
      required: !!q.required,
      ...(q.type === 'single' ? { answers: ((q.answers as string[]) ?? []).map((x) => String(x).trim()).filter(Boolean) } : {}),
    })),
  })
}

/** a session of a series: the first sync makes the one recurring Zoom meeting; later ones move / rename its occurrence */
async function syncSeries(admin: SupabaseClient, a: Account, m: Row, topic: string) {
  const sid = String(m.series_id)
  const { data: all } = await admin.from('meetings').select('id, meeting_date, start_time, end_time, status, zoom_meeting_id').eq('series_id', sid).order('meeting_date')
  const rows = (all ?? []) as Row[]
  const zoomId = String(m.zoom_meeting_id ?? rows.find((r) => r.zoom_meeting_id)?.zoom_meeting_id ?? '')
  const reg = !!m.needs_registration
  try {
    if (!zoomId) {
      const live = rows.filter((r) => r.status !== 'cancelled')
      const first = live[0] ?? m
      const last = live[live.length - 1] ?? m
      const days = [...new Set(((m.repeat_days as number[]) ?? []).length ? (m.repeat_days as number[]) : live.map((r) => new Date(`${r.meeting_date}T00:00:00Z`).getUTCDay()))]
      const made = await zoom(a, 'POST', `/users/${hostOf(a)}/meetings`, {
        topic: topic.slice(0, 200),
        type: 8,
        start_time: `${first.meeting_date}T${hms(String(first.start_time))}`,
        timezone: 'Asia/Kolkata',
        duration: minutesBetween(String(m.start_time), String(m.end_time)),
        recurrence: {
          type: 2,
          repeat_interval: 1,
          weekly_days: days.map((d) => d + 1).sort().join(','),
          end_date_time: `${(m.repeat_until as string) || last.meeting_date}T18:29:00Z`,
        },
        settings: { join_before_host: true, waiting_room: false, auto_recording: a.cloud_record ? 'cloud' : 'none', ...regSettings(reg, true) },
      })
      const zid = String(made.id)
      await putQuestions(a, zid, m)
      const got = await mapOccurrences(admin, a, zid, sid)
      await admin
        .from('meetings')
        .update({
          zoom_meeting_id: zid,
          link: String(got.join_url ?? made.join_url ?? ''),
          zoom_start_url: String(made.start_url ?? ''),
          zoom_password: String(made.password ?? ''),
          zoom_registration_url: reg ? String(got.registration_url ?? made.registration_url ?? '') || null : null,
          zoom_error: null,
        })
        .eq('series_id', sid)
        .neq('status', 'cancelled')
      // sessions picked on days Zoom doesn't repeat on (none, normally): left as they are
      return { ok: true, zoom_id: zid }
    }
    // the series' name / registration (whole meeting), then this session's own time (its occurrence)
    await zoom(a, 'PATCH', `/meetings/${zoomId}`, { topic: topic.slice(0, 200), settings: regSettings(reg, true) })
    await putQuestions(a, zoomId, m)
    let occ = String(m.zoom_occurrence_id ?? '')
    if (!occ) {
      await mapOccurrences(admin, a, zoomId, sid)
      const { data: again } = await admin.from('meetings').select('zoom_occurrence_id').eq('id', String(m.id)).maybeSingle()
      occ = String(again?.zoom_occurrence_id ?? '')
    }
    if (occ) await zoom(a, 'PATCH', `/meetings/${zoomId}?occurrence_id=${occ}`, { start_time: `${m.meeting_date}T${hms(String(m.start_time))}`, timezone: 'Asia/Kolkata', duration: minutesBetween(String(m.start_time), String(m.end_time)) })
    const got = await zoom(a, 'GET', `/meetings/${zoomId}`)
    await admin
      .from('meetings')
      .update({ zoom_meeting_id: zoomId, link: String(got.join_url ?? m.link ?? ''), zoom_start_url: String(got.start_url ?? ''), zoom_password: String(got.password ?? ''), zoom_registration_url: reg ? String(got.registration_url ?? '') || null : null, zoom_error: null })
      .eq('id', String(m.id))
    return { ok: true, zoom_id: zoomId }
  } catch (e) {
    await admin.from('meetings').update({ zoom_error: (e as Error).message }).eq('id', String(m.id))
    return { error: (e as Error).message }
  }
}

/** a session of a series: the key of its held meeting (its instance UUID, by India date) for reports / recordings; null = not held yet */
async function sessionKey(a: Account, kind: 'meeting' | 'event', row: Row, zoomId: string): Promise<string | null> {
  if (kind === 'meeting' ? !row.series_id : !row.zoom_occurrence_id) return zoomId
  const day = String(kind === 'meeting' ? row.meeting_date : row.event_date)
  try {
    const got = await zoom(a, 'GET', `/past_meetings/${zoomId}/instances`)
    const hit = ((got.meetings as Row[]) ?? []).filter((x) => x.start_time && istDay(String(x.start_time)) === day).pop()
    return hit?.uuid ? uuidPath(String(hit.uuid)) : null
  } catch {
    return null
  }
}

async function syncEvent(admin: SupabaseClient, id: string) {
  const { data: ev } = await admin.from('events').select('*').eq('id', id).maybeSingle()
  if (!ev || !ev.zoom_account_id || ev.is_cancelled || !ev.start_time) return { skipped: true }
  if (ev.webinar_id) {
    const { data: on } = await admin.rpc('webinar_series_on', { p_webinar: ev.webinar_id })
    if (on) return await syncWebinarSeries(admin, String(ev.webinar_id), null)
  }
  const a = await loadAccount(admin, ev.zoom_account_id)
  if (!a) return { skipped: true }
  try {
    const topic = ev.topic ? `${ev.title} — ${ev.topic}` : ev.title
    // a webinar date has Zoom registration, unless the webinar's "Need registration?" is off (a plain meeting)
    let reg = !!ev.webinar_id
    if (reg) {
      const { data: w } = await admin.from('webinars').select('needs_registration').eq('id', String(ev.webinar_id)).maybeSingle()
      if (w && w.needs_registration === false) reg = false
    }
    const z = await upsertZoom(a, ev.zoom_kind === 'webinar' ? 'webinar' : 'meeting', ev.zoom_webinar_id, topic, ev.event_date, ev.start_time, ev.end_time, reg)
    await admin
      .from('events')
      .update({ zoom_webinar_id: z.id, meeting_link: z.join_url || ev.meeting_link, zoom_start_url: z.start_url, zoom_password: z.password, zoom_error: null, zoom_pull_count: 0, zoom_pulled_at: null })
      .eq('id', id)
    return { ok: true, zoom_id: z.id }
  } catch (e) {
    await admin.from('events').update({ zoom_error: (e as Error).message }).eq('id', id)
    return { error: (e as Error).message }
  }
}

// ---------------- a weekly webinar as one Zoom recurring meeting (workspaces with 'webinar-recurring') ----------------
const istHm = (iso: string) => new Date(Date.parse(iso) + 330 * 60_000).toISOString().slice(11, 16)
const evKey = (e: Row) => `${e.event_date}|${e.start_time}|${e.end_time}`

/**
 * Keeps the webinar's recurring Zoom meeting in step with its dates (one event each): makes it (weekly on its days, until
 * its end date, registration for each occurrence), changes it when the schedule changed, moves the occurrence of a
 * rescheduled date, gives a date moved to a day the repeat doesn't cover its own meeting, removes the occurrences of
 * deleted dates, and keeps each date's occurrence id / links on its event.
 */
/** a recurring webinar's registration: each date (occurrence) on its own, or none when "Need registration?" is off */
const seriesReg = (w: Row) => (w.needs_registration === false ? { approval_type: 2 } : { approval_type: 0, registration_type: 2 })

async function syncWebinarSeries(admin: SupabaseClient, webinarId: string, rule: string | null) {
  const { data: w } = await admin.from('webinars').select('*').eq('id', webinarId).maybeSingle()
  if (!w || w.archived_at || w.repeat !== 'weekly') return { skipped: true }
  const fail = async (msg: string) => {
    await admin.from('webinars').update({ zoom_series_error: msg }).eq('id', webinarId)
    return { error: msg }
  }
  const a = await loadAccount(admin, w.zoom_account_id)
  if (!a) return await fail('The webinar’s Zoom account was removed or switched off.')
  const now = Date.now()
  const startsAt = (e: Row) => Date.parse(`${e.event_date}T${hms(String(e.start_time))}+05:30`)
  const { data: evs } = await admin.from('events').select('*').eq('webinar_id', webinarId).order('event_date').order('start_time')
  const all = (evs ?? []) as Row[]
  const live = all.filter((e) => !e.is_cancelled && startsAt(e) > now)
  const gone = all.filter((e) => e.is_cancelled && startsAt(e) > now)
  const topic = String(w.title ?? 'Webinar').slice(0, 200)
  const duration = minutesBetween(String(w.start_time), String(w.end_time))
  const recurrence = () => ({
    type: 2,
    repeat_interval: 1,
    weekly_days: [...new Set((w.weekdays as number[]) ?? [])].map((d) => d + 1).sort().join(','),
    end_date_time: `${w.stop_date}T18:29:00Z`,
  })
  let zid = String(w.zoom_series_id ?? '')
  try {
    if (!zid || zid.startsWith('pending:')) {
      if (!live.length) return { ok: true, note: 'no coming dates' }
      // one maker at a time (two syncs can start together)
      const claim = `pending:${new Date().toISOString()}`
      const stale = zid.startsWith('pending:') && Date.parse(zid.slice(8)) < now - 5 * 60_000
      if (zid && !stale) return { busy: true }
      const q = admin.from('webinars').update({ zoom_series_id: claim }).eq('id', webinarId)
      const { data: got } = await (zid ? q.eq('zoom_series_id', zid) : q.is('zoom_series_id', null)).select('id')
      if (!got?.length) return { busy: true }
      const first = live[0]
      let made: Row
      try {
        made = await zoom(a, 'POST', `/users/${hostOf(a)}/meetings`, {
          topic,
          type: 8,
          start_time: `${first.event_date}T${hms(String(w.start_time))}`,
          timezone: 'Asia/Kolkata',
          duration,
          recurrence: recurrence(),
          settings: {
            // people are registered by the workflow for one date (occurrence) each, approved straight away, each with
            // their own link; Zoom's own emails off. "Need registration?" off: no registration (join with the plain link)
            ...seriesReg(w),
            registrants_email_notification: false,
            registrants_confirmation_email: false,
            auto_recording: a.cloud_record ? 'cloud' : 'none',
          },
        })
      } catch (e) {
        await admin.from('webinars').update({ zoom_series_id: null }).eq('id', webinarId).eq('zoom_series_id', claim)
        throw e
      }
      zid = String(made.id)
      await admin.from('webinars').update({ zoom_series_id: zid }).eq('id', webinarId)
      if (w.needs_registration !== false) {
        try {
          await zoom(a, 'PATCH', `/meetings/${zid}/registrants/questions`, { questions: [{ field_name: 'last_name', required: true }, { field_name: 'phone', required: true }] })
        } catch (e) {
          console.log('zoom registrant questions', zid, (e as Error).message)
        }
      }
    } else if (rule == null || w.zoom_series_rule !== rule) {
      // the schedule / name changed: the whole recurring meeting
      const first = live[0]
      try {
        await zoom(a, 'PATCH', `/meetings/${zid}`, {
          topic,
          duration,
          timezone: 'Asia/Kolkata',
          settings: seriesReg(w),
          ...(first ? { start_time: `${first.event_date}T${hms(String(w.start_time))}`, recurrence: recurrence() } : {}),
        })
      } catch (e) {
        // gone in Zoom: made again on the next sync
        if (e instanceof ZoomError && (e.status === 404 || e.code === 3001)) {
          await admin.from('webinars').update({ zoom_series_id: null, zoom_series_rule: null }).eq('id', webinarId)
          await admin.from('events').update({ zoom_occurrence_id: null, zoom_sync_key: null }).eq('webinar_id', webinarId)
          return { error: 'The recurring Zoom meeting was gone: it is made again.' }
        }
        throw e
      }
    }

    const got = await zoom(a, 'GET', `/meetings/${zid}`)
    const occs = ((got.occurrences as Row[]) ?? []).filter((o) => o.occurrence_id && o.start_time && o.status !== 'deleted')
    const byDay = new Map<string, Row>()
    for (const o of occs) byDay.set(istDay(String(o.start_time)), o)
    const used = new Set<string>()
    for (const e of live) {
      const o = byDay.get(String(e.event_date))
      const st = String(e.start_time).slice(0, 5)
      const dur = minutesBetween(String(e.start_time), String(e.end_time ?? e.start_time))
      if (o) {
        used.add(String(o.occurrence_id))
        if (istHm(String(o.start_time)) !== st || Number(o.duration) !== dur)
          await zoom(a, 'PATCH', `/meetings/${zid}?occurrence_id=${encodeURIComponent(String(o.occurrence_id))}`, {
            start_time: `${e.event_date}T${hms(String(e.start_time))}`,
            timezone: 'Asia/Kolkata',
            duration: dur,
          })
        // made before as a meeting of its own: that one goes
        if (e.zoom_webinar_id && String(e.zoom_webinar_id) !== zid) await removeZoom(admin, { account: a.id, zoom_id: e.zoom_webinar_id, kind: 'meeting' })
        await admin
          .from('events')
          .update({
            zoom_webinar_id: zid,
            zoom_occurrence_id: String(o.occurrence_id),
            zoom_kind: 'meeting',
            meeting_link: String(got.join_url ?? '') || e.meeting_link,
            zoom_start_url: String(got.start_url ?? ''),
            zoom_password: String(got.password ?? ''),
            zoom_error: null,
            zoom_sync_key: evKey(e),
          })
          .eq('id', String(e.id))
      } else {
        // a date the repeat doesn't cover (moved to another day): a meeting of its own
        const own = e.zoom_webinar_id && String(e.zoom_webinar_id) !== zid ? String(e.zoom_webinar_id) : null
        try {
          const z = await upsertZoom(a, 'meeting', own, topic, String(e.event_date), String(e.start_time), e.end_time ? String(e.end_time) : null, true)
          await admin
            .from('events')
            .update({ zoom_webinar_id: z.id, zoom_occurrence_id: null, zoom_kind: 'meeting', meeting_link: z.join_url || e.meeting_link, zoom_start_url: z.start_url, zoom_password: z.password, zoom_error: null, zoom_sync_key: evKey(e) })
            .eq('id', String(e.id))
        } catch (err) {
          await admin.from('events').update({ zoom_error: (err as Error).message }).eq('id', String(e.id))
        }
      }
    }
    // occurrences no date is on any more (deleted / moved dates): removed from Zoom
    for (const o of occs)
      if (!used.has(String(o.occurrence_id)) && Date.parse(String(o.start_time)) > now)
        await removeZoom(admin, { account: a.id, zoom_id: zid, kind: 'meeting', occurrence: o.occurrence_id })
    for (const e of gone) {
      if (e.zoom_webinar_id && String(e.zoom_webinar_id) !== zid) await removeZoom(admin, { account: a.id, zoom_id: e.zoom_webinar_id, kind: 'meeting' })
      if (e.zoom_occurrence_id || e.zoom_webinar_id) await admin.from('events').update({ zoom_occurrence_id: null, zoom_webinar_id: null, zoom_sync_key: null }).eq('id', String(e.id))
    }
    await admin.from('webinars').update({ zoom_series_rule: rule ?? w.zoom_series_rule, zoom_series_error: null }).eq('id', webinarId)
    return { ok: true, zoom_id: zid, dates: live.length }
  } catch (e) {
    return await fail((e as Error).message)
  }
}

async function removeZoom(admin: SupabaseClient, b: Row) {
  const a = await loadAccount(admin, b.account)
  if (a && b.zoom_id) {
    try {
      // a session of a series: only its occurrence
      await zoom(a, 'DELETE', `/${b.kind === 'webinar' ? 'webinars' : 'meetings'}/${b.zoom_id}${b.occurrence ? `?occurrence_id=${encodeURIComponent(String(b.occurrence))}` : ''}`)
    } catch (e) {
      if (!(e instanceof ZoomError) || e.status !== 404) console.log('zoom delete', (e as Error).message)
    }
  }
  if (b.clear) await admin.from('meetings').update({ zoom_meeting_id: null, zoom_start_url: null, zoom_password: null, zoom_error: null }).eq('id', String(b.clear))
  if (b.clear_event) await admin.from('events').update({ zoom_webinar_id: null, zoom_start_url: null, zoom_password: null, zoom_error: null }).eq('id', String(b.clear_event))
  return { ok: true }
}

// ---------------- attendance / comments ----------------
const norm = (s: unknown) => String(s ?? '').trim().toLowerCase()

/** "00:12:05 From Asha to Everyone:\n\tHello" / "00:12:05\t From  Asha : Hello" (elapsed time in the cloud recording chat file) */
function parseChat(text: string, startedAt: number) {
  const out: { name: string; body: string; at: string | null }[] = []
  const head = /^(\d{1,2}):(\d{2}):(\d{2})\s+From\s+(.+?)(?:\s+to\s+(.+?))?\s*:\s*(.*)$/i
  for (const raw of text.split(/\r?\n/)) {
    const m = raw.match(head)
    if (m) {
      const secs = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])
      out.push({ name: m[4].trim(), body: m[6].trim(), at: startedAt ? new Date(startedAt + secs * 1000).toISOString() : null })
    } else if (out.length && raw.trim()) {
      const last = out[out.length - 1]
      last.body = last.body ? `${last.body}\n${raw.trim()}` : raw.trim()
    }
  }
  return out.filter((c) => c.body)
}

async function pull(admin: SupabaseClient, kind: 'meeting' | 'event', id: string, manual = false) {
  const table = kind === 'meeting' ? 'meetings' : 'events'
  const { data: row } = await admin.from(table).select('*').eq('id', id).maybeSingle()
  let zoomId = kind === 'meeting' ? row?.zoom_meeting_id : row?.zoom_webinar_id
  // a meeting imported from a Zoom recording (auto-import / manual import): its held meeting is the recording's
  // instance (its UUID), so attendance, Q&A and chat come from that one session
  let importKey: string | null = null
  if (row && !zoomId && kind === 'meeting' && row.zoom_import) {
    const { data: rec } = await admin.from('meeting_recordings').select('zoom_uuid').eq('meeting_id', id).eq('source', 'zoom').not('zoom_uuid', 'is', null).order('recorded_at').limit(1).maybeSingle()
    if (rec?.zoom_uuid) {
      importKey = uuidPath(String(rec.zoom_uuid))
      zoomId = importKey
    }
  }
  if (!row || !zoomId) return { error: 'No Zoom meeting on this one yet.' }
  const a = await loadAccount(admin, row.zoom_account_id)
  if (!a) return { error: 'Its Zoom account was removed or switched off.' }
  const isWebinar = kind === 'event' && row.zoom_kind === 'webinar'
  const notes: string[] = []
  // a session of a series: its own held meeting (the recurring meeting's instance on that date)
  const sKey = importKey ?? (await sessionKey(a, kind, row, String(zoomId)))

  // attendance, Q&A, polls and chat of one held session (its key: the meeting ID, or a session's UUID)
  const fetchSession = async (sKey: string | null) => {
    // 1. who joined (several joins of one person are added up)
    let participants: Row[] = []
    try {
      // the report (scope report:read:…:admin); an account connected without it (e.g. Connect with Zoom): the past
      // meeting / webinar participants (scope meeting:read:list_past_participants / webinar:read:list_past_participants)
      const w = isWebinar ? 'webinars' : 'meetings'
      participants = await zoomAll(a, `/report/${w}/${sKey ?? '0'}/participants`, 'participants').catch((e) =>
        e instanceof ZoomError && /scope/i.test(e.message) ? zoomAll(a, `/past_${w}/${sKey ?? '0'}/participants`, 'participants') : Promise.reject(e),
      )
    } catch (e) {
      // 3001 "Meeting does not exist" = not held yet, or Zoom hasn't made the report yet
      notes.push(
        e instanceof ZoomError && (e.code === 3001 || e.status === 404)
          ? 'Attendance: Zoom has no report yet — the meeting hasn’t been held, or ended only a few minutes ago.'
          : `Attendance: ${(e as Error).message}`,
      )
    }
    const people = new Map<string, { name: string; email: string; join: string | null; leave: string | null; secs: number; sessions: number }>()
    for (const p of participants) {
      const email = norm(p.user_email)
      const name = String(p.name ?? '').trim()
      const key = email || `name:${norm(name)}`
      const cur = people.get(key) ?? { name, email, join: null, leave: null, secs: 0, sessions: 0 }
      const j = p.join_time ? String(p.join_time) : null
      const l = p.leave_time ? String(p.leave_time) : null
      if (j && (!cur.join || j < cur.join)) cur.join = j
      if (l && (!cur.leave || l > cur.leave)) cur.leave = l
      cur.secs += Number(p.duration) || 0
      cur.sessions++
      if (!cur.name && name) cur.name = name
      people.set(key, cur)
    }

    // leads to match: the meeting's lead, or leads of the event's business, by email
    const emails = [...people.values()].map((p) => p.email).filter(Boolean)
    const leadByEmail = new Map<string, string>()
    // a team (internal) meeting has no leads to match
    if (emails.length && !(kind === 'meeting' && row.kind === 'team')) {
      let q = admin.from('leads').select('id, email').eq('tenant_id', row.tenant_id).in('email', emails)
      if (row.business_id) q = q.eq('business_id', row.business_id)
      const { data: ls } = await q
      for (const l of ls ?? []) leadByEmail.set(norm(l.email), l.id)
    }
    // a webinar date: the leads registered for it (by the email they registered with)
    if (kind === 'event' && row.webinar_id) {
      const { data: regs } = await admin.from('webinar_registrations').select('lead_id, leads(email, phone)').eq('event_id', id)
      for (const r of (regs ?? []) as unknown as { lead_id: string; leads: { email: string | null; phone: string | null } | null }[]) {
        // the email they registered with: their own, else the placeholder from their phone
        for (const e of [norm(r.leads?.email), placeholderEmail(r.leads?.phone)]) if (e && !leadByEmail.has(e)) leadByEmail.set(e, r.lead_id)
      }
    }
    let meetingLead: { id: string; email: string; first: string } | null = null
    if (kind === 'meeting' && row.lead_id) {
      const { data: l } = await admin.from('leads').select('id, email, first_name').eq('id', row.lead_id).maybeSingle()
      if (l) meetingLead = { id: l.id, email: norm(l.email), first: norm(l.first_name) }
    }
    const leadFor = (email: string, name: string) => {
      if (email && leadByEmail.has(email)) return leadByEmail.get(email)!
      if (meetingLead && ((email && email === meetingLead.email) || (!email && meetingLead.first && norm(name).startsWith(meetingLead.first)))) return meetingLead.id
      return null
    }

    const att = [...people.values()].map((p) => ({
      tenant_id: row.tenant_id,
      meeting_id: kind === 'meeting' ? id : null,
      event_id: kind === 'event' ? id : null,
      lead_id: leadFor(p.email, p.name),
      name: p.name || null,
      email: p.email || null,
      join_time: p.join,
      leave_time: p.leave,
      minutes: Math.round(p.secs / 60),
      sessions: p.sessions,
    }))
    const nameToEmail = new Map(att.filter((p) => p.name && p.email).map((p) => [norm(p.name), p.email!]))

    // 2. Q&A (webinars; meetings where Zoom has it)
    const comments: Row[] = []
    try {
      // webinars: past_webinars (scope webinar:read:past_qa:admin), else the report
      const qa = isWebinar
        ? await zoom(a, 'GET', `/past_webinars/${zoomId}/qa`).catch(() => zoom(a, 'GET', `/report/webinars/${zoomId}/qa`))
        : await zoom(a, 'GET', `/report/meetings/${sKey ?? '0'}/qa`).catch(() => zoom(a, 'GET', `/past_meetings/${sKey ?? '0'}/qa`))
      for (const q of (qa.questions as Row[]) ?? []) {
        const email = norm(q.email)
        const name = String(q.name ?? '').trim()
        for (const d of (q.question_details as Row[]) ?? []) {
          if (!d.question) continue
          comments.push({
            kind: 'qa',
            name: name || null,
            email: email || null,
            lead_id: leadFor(email, name),
            body: String(d.question),
            answer: d.answer ? String(d.answer) : null,
            said_at: d.create_time ? String(d.create_time) : null,
          })
        }
      }
    } catch (e) {
      if (isWebinar) notes.push(`Q&A: ${(e as Error).message}`)
    }

    // 2b. polls (webinars, and the meetings of webinar dates): each answer kept as question → answer
    let pollsFound = false
    if (isWebinar || (kind === 'event' && row.webinar_id)) {
      try {
        const pl = isWebinar
          ? await zoom(a, 'GET', `/past_webinars/${zoomId}/polls`).catch(() => zoom(a, 'GET', `/report/webinars/${zoomId}/polls`))
          : await zoom(a, 'GET', `/past_meetings/${sKey ?? '0'}/polls`).catch(() => zoom(a, 'GET', `/report/meetings/${sKey ?? '0'}/polls`))
        pollsFound = true
        for (const q of (pl.questions as Row[]) ?? []) {
          const email = norm(q.email)
          const name = String(q.name ?? '').trim()
          for (const d of (q.question_details as Row[]) ?? []) {
            if (!d.question) continue
            comments.push({
              kind: 'poll',
              name: name || null,
              email: email || null,
              lead_id: leadFor(email, name),
              body: String(d.question),
              answer: d.answer != null ? String(d.answer) : null,
              said_at: d.date_time ? String(d.date_time) : null,
            })
          }
        }
      } catch (e) {
        if (!(e instanceof ZoomError) || (e.status !== 404 && e.code !== 3001 && e.code !== 12702)) notes.push(`Polls: ${(e as Error).message}`)
      }
    }

    // 3. chat, from the cloud recording (and Zoom's own transcript, kept on the recording)
    let chatFound = false
    let zoomTranscript: string | null = null
    try {
      const rec = await zoom(a, 'GET', `/meetings/${sKey ?? '0'}/recordings`)
      const started = rec.start_time ? Date.parse(String(rec.start_time)) : 0
      const tf = ((rec.recording_files as Row[]) ?? []).find((f) => f.file_type === 'TRANSCRIPT' && f.download_url)
      if (tf) {
        const res = await fetch(`${tf.download_url}${String(tf.download_url).includes('?') ? '&' : '?'}access_token=${await tokenFor(a)}`).catch(() => null)
        if (res?.ok) zoomTranscript = vttText(await res.text()) || null
      }
      for (const f of ((rec.recording_files as Row[]) ?? []).filter((f) => f.file_type === 'CHAT' && f.download_url)) {
        const res = await fetch(`${f.download_url}${String(f.download_url).includes('?') ? '&' : '?'}access_token=${await tokenFor(a)}`)
        if (!res.ok) continue
        chatFound = true
        for (const c of parseChat(await res.text(), f.recording_start ? Date.parse(String(f.recording_start)) : started)) {
          const email = nameToEmail.get(norm(c.name)) ?? ''
          comments.push({ kind: 'chat', name: c.name, email: email || null, lead_id: leadFor(email, c.name), body: c.body, answer: null, said_at: c.at })
        }
      }
    } catch (e) {
      if (!(e instanceof ZoomError) || e.status !== 404) notes.push(`Chat: ${(e as Error).message}`)
    }
    return { att, comments, chatFound, pollsFound, zoomTranscript }
  }

  // a meeting with its Zoom recordings: each recording's session on its own (ended and started again = 2 sessions),
  // so every recording shows its own attendees, Q&A and chat; else the meeting's session as before
  const { data: recSessions } =
    kind === 'meeting'
      ? await admin.from('meeting_recordings').select('zoom_uuid').eq('meeting_id', id).eq('source', 'zoom').not('zoom_uuid', 'is', null)
      : { data: [] as { zoom_uuid: string }[] }
  const uuids = [...new Set(((recSessions ?? []) as { zoom_uuid: string }[]).map((x) => String(x.zoom_uuid)).filter((u) => /^[A-Za-z0-9+/=]{16,}$/.test(u)))]
  const runs: { key: string | null; session: string | null }[] = uuids.length ? uuids.map((u) => ({ key: uuidPath(u), session: u })) : [{ key: sKey, session: null }]
  type Got = Awaited<ReturnType<typeof fetchSession>>
  const att: (Got['att'][number] & { zoom_session: string | null })[] = []
  const comments: Row[] = []
  let chatFound = false
  let pollsFound = false
  for (const run of runs) {
    const got = await fetchSession(run.key)
    att.push(...got.att.map((p) => ({ ...p, zoom_session: run.session })))
    comments.push(...got.comments.map((c) => ({ ...c, zoom_session: run.session })))
    chatFound ||= got.chatFound
    pollsFound ||= got.pollsFound
    // Zoom's own transcript on that session's recording (once; a recording added before it was kept)
    if (run.session && got.zoomTranscript) {
      await admin.from('meeting_recordings').update({ zoom_transcript: got.zoomTranscript }).eq('meeting_id', id).eq('zoom_uuid', run.session).is('zoom_transcript', null)
    }
  }

  // keep the fresh copy (only replace what Zoom gave back)
  if (att.length) {
    await admin.from('zoom_attendance').delete().eq(kind === 'meeting' ? 'meeting_id' : 'event_id', id)
    await admin.from('zoom_attendance').insert(att)
  }
  const qaRows = comments.filter((c) => c.kind === 'qa')
  const chatRows = comments.filter((c) => c.kind === 'chat')
  const pollRows = comments.filter((c) => c.kind === 'poll')
  for (const [k, rows, got] of [['qa', qaRows, qaRows.length > 0], ['chat', chatRows, chatFound], ['poll', pollRows, pollsFound && pollRows.length > 0]] as const) {
    if (!got) continue
    await admin.from('zoom_comments').delete().eq(kind === 'meeting' ? 'meeting_id' : 'event_id', id).eq('kind', k)
    if (rows.length)
      await admin.from('zoom_comments').insert(rows.map((c) => ({ ...c, tenant_id: row.tenant_id, meeting_id: kind === 'meeting' ? id : null, event_id: kind === 'event' ? id : null })))
  }

  // the first pull writes "attended" on each matched lead
  if (row.zoom_pull_count === 0 && att.length) {
    const what = kind === 'meeting' ? 'the Zoom meeting' : `${row.title} (Zoom)`
    const acts = att
      .filter((p, k) => p.lead_id && att.findIndex((x) => x.lead_id === p.lead_id) === k)
      .map((p) => ({ tenant_id: row.tenant_id, lead_id: p.lead_id, kind: 'note', note: `Attended ${what} · ${p.minutes} min` }))
    if (acts.length) await admin.from('lead_activities').insert(acts)
  }

  // Zoom's report can lag a few minutes after the end: with nothing back yet, the first pull is tried again
  // on the next run (every 5 minutes) for up to 2 hours after the end
  const endAt = Date.parse(
    kind === 'meeting'
      ? `${row.meeting_date}T${String(row.end_time).slice(0, 8)}+05:30`
      : `${row.end_date ?? row.event_date}T${String(row.end_time ?? row.start_time ?? '23:00').slice(0, 8)}+05:30`,
  )
  const retry = !att.length && (row.zoom_pull_count ?? 0) === 0 && Date.now() - endAt < 2 * 3_600_000
  await admin
    .from(table)
    .update({
      zoom_pulled_at: new Date().toISOString(),
      zoom_pull_count: retry ? 0 : (row.zoom_pull_count ?? 0) + 1,
      zoom_error: notes.length && !att.length && !retry ? notes.join(' · ') : null,
    })
    .eq('id', id)
  // the cloud recording (copied, transcribed and summarised by rec_work)
  let recording = false
  try {
    const f = await findRecording(admin, kind, id)
    recording = f.found
    if (!f.found && f.note && Date.now() - endAt > 30 * 60_000) notes.push(f.note)
    // Refresh: a recording whose video wasn't copied (e.g. it was over the upload limit) is copied again
    if (f.found && manual) {
      const { data: again } = await admin
        .from('meeting_recordings')
        .update({ copy_status: 'waiting', copy_tries: 0 })
        .eq(kind === 'meeting' ? 'meeting_id' : 'event_id', id)
        .eq('source', 'zoom')
        .is('video_path', null)
        .like('copy_error', 'Video not copied%')
        .select('id')
      if (again?.length) notes.push('copying the video again (a few minutes)')
    }
  } catch (e) {
    notes.push(`Recording: ${(e as Error).message}`)
  }
  return { ok: true, attendees: att.length, questions: qaRows.length, polls: pollRows.length, chat: chatRows.length, chat_found: chatFound, recording, notes }
}

// ---------------- recordings (meeting_recordings, bucket meeting-recordings) ----------------
const REC_BUCKET = 'meeting-recordings'
const SUPA_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const VIDEO_PREF = ['shared_screen_with_speaker_view', 'shared_screen_with_speaker_view(CC)', 'active_speaker', 'speaker_view', 'shared_screen_with_gallery_view', 'gallery_view', 'shared_screen']

/** Zoom's recording of a meeting / webinar date → one meeting_recordings row to copy (once its files are ready) */
async function findRecording(admin: SupabaseClient, kind: 'meeting' | 'event', id: string): Promise<{ found: boolean; note?: string }> {
  const table = kind === 'meeting' ? 'meetings' : 'events'
  const { data: row } = await admin.from(table).select('*').eq('id', id).maybeSingle()
  const zoomId = kind === 'meeting' ? row?.zoom_meeting_id : row?.zoom_webinar_id
  if (!row || !zoomId) return { found: false }
  const checkedAt = new Date().toISOString()
  // what Zoom said, kept on the meeting / event for the Recording tab
  const say = async (r: { found: boolean; note?: string }, state: string) => {
    await admin.from(table).update({ rec_checked_at: checkedAt, rec_state: state }).eq('id', id)
    return r
  }
  await admin.from(table).update({ rec_checked_at: checkedAt }).eq('id', id)
  const a = await loadAccount(admin, row.zoom_account_id)
  if (!a) return { found: false }
  let rec: Row
  try {
    // a session of a series: its own held meeting; not held yet = no recording yet
    const key = await sessionKey(a, kind, row, String(zoomId))
    if (!key) return say({ found: false, note: 'Recording: none on Zoom yet.' }, 'none')
    rec = await zoom(a, 'GET', `/meetings/${key}/recordings`)
  } catch (e) {
    // 3301: no recording (not recorded, or not cloud recording)
    if (e instanceof ZoomError && (e.status === 404 || e.code === 3301)) return say({ found: false, note: 'Recording: none on Zoom (was cloud recording on?).' }, 'none')
    return say({ found: false, note: `Recording: ${(e as Error).message}` }, 'error')
  }
  const files = ((rec.recording_files as Row[]) ?? []).filter((f) => f.download_url)
  const media = files.filter((f) => f.file_type === 'MP4' || f.file_type === 'M4A')
  if (!media.length) return say({ found: false, note: 'Recording: none on Zoom yet.' }, 'none')
  if (media.some((f) => f.status && f.status !== 'completed')) return say({ found: false, note: 'Recording: Zoom is still processing it.' }, 'processing')
  await admin.from(table).update({ rec_state: 'ready' }).eq('id', id)
  const uuid = String(rec.uuid ?? `${zoomId}-${rec.start_time ?? ''}`)
  const { data: have } = await admin.from('meeting_recordings').select('id').eq('tenant_id', row.tenant_id).eq('zoom_uuid', uuid).maybeSingle()
  if (have) return { found: true }
  const keep = files
    .filter((f) => ['MP4', 'M4A', 'TRANSCRIPT'].includes(String(f.file_type)))
    .map((f) => ({ id: f.id, file_type: f.file_type, recording_type: f.recording_type, file_size: f.file_size, file_extension: f.file_extension, download_url: f.download_url }))
  const { error } = await admin.from('meeting_recordings').insert({
    tenant_id: row.tenant_id,
    meeting_id: kind === 'meeting' ? id : null,
    event_id: kind === 'event' ? id : null,
    source: 'zoom',
    title: String(rec.topic ?? row.title ?? 'Zoom recording'),
    zoom_uuid: uuid,
    zoom_files: keep,
    recorded_at: rec.start_time ?? null,
    duration_sec: rec.duration ? Number(rec.duration) * 60 : null,
    copy_status: 'waiting',
    ai_status: 'waiting',
  })
  if (error && !/duplicate/i.test(error.message)) return { found: false, note: `Recording: ${error.message}` }
  return { found: true }
}

/** a file from a URL streamed straight into our bucket (no full copy in memory) → its size */
async function streamToStorage(url: string, path: string, mime: string): Promise<number> {
  const res = await fetch(url)
  if (!res.ok || !res.body) throw new Error(`download answered ${res.status}`)
  const len = res.headers.get('content-length')
  const up = await fetch(`${SUPA_URL}/storage/v1/object/${REC_BUCKET}/${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${SERVICE_KEY}`, apikey: SERVICE_KEY, 'Content-Type': mime, 'x-upsert': 'true', ...(len ? { 'Content-Length': len } : {}) },
    body: res.body,
    duplex: 'half',
  } as RequestInit)
  if (!up.ok) {
    const t = await up.text().catch(() => '')
    if (up.status === 413 || /maximum allowed size|too large/i.test(t))
      throw new Error('the file is bigger than the storage upload limit (Supabase → Storage → Settings → Upload file size limit)')
    throw new Error(`storage answered ${up.status} ${t.slice(0, 200)}`)
  }
  return Number(len) || 0
}

/** Zoom's transcript (WebVTT) as readable lines: [mm:ss] Name: text */
function vttText(vtt: string) {
  const out: string[] = []
  for (const block of vtt.replace(/\r/g, '').split(/\n\n+/)) {
    const lines = block.split('\n').filter(Boolean)
    const ti = lines.findIndex((l) => l.includes('-->'))
    if (ti < 0) continue
    const m = /(\d+):(\d+):(\d+)/.exec(lines[ti])
    const at = m ? `${String(Number(m[1]) * 60 + Number(m[2])).padStart(2, '0')}:${m[3]}` : ''
    const text = lines.slice(ti + 1).join(' ').trim()
    if (text) out.push(`[${at}] ${text}`)
  }
  return out.join('\n')
}

const REC_PROMPT = `This is the recording of a business meeting in India (usually a sales or client meeting; it may be in Hindi, English or Hinglish).
Return JSON with:
- "transcript": the full conversation, one line per turn: "[mm:ss] Speaker: words". Use people's names when they are said, else "Host" / "Client" / "Speaker 1". Write Hindi in Roman script (Hinglish), as spoken.
- "summary": in simple English, Markdown bullets under these bold headings: **Purpose**, **Key points**, **What the client asked / objections**, **Prices and offers mentioned**, **Decisions**, **Next steps** (who does what, by when). Use only what was said; write "—" where nothing was said.`
const SUMMARY_PROMPT = `Below is the transcript of a business meeting in India (it may be in Hindi, English or Hinglish).
Return JSON with "summary": in simple English, Markdown bullets under these bold headings: **Purpose**, **Key points**, **What the client asked / objections**, **Prices and offers mentioned**, **Decisions**, **Next steps** (who does what, by when). Use only what was said; write "—" where nothing was said.

TRANSCRIPT:
`

/** the workspace's Gemini connection, or why AI can't run */
async function geminiFor(admin: SupabaseClient, tenantId: string) {
  const { data: conn } = await admin.from('integrations').select('id, config').eq('tenant_id', tenantId).eq('provider', 'gemini').eq('is_enabled', true).order('updated_at', { ascending: false }).limit(1).maybeSingle()
  const cfg = (conn?.config ?? {}) as Record<string, string>
  const key = String(cfg.api_key ?? '').trim()
  if (!conn || !key) return { error: 'Connect Gemini AI in System Connections for the transcript and summary.' }
  const limit = Number(cfg.monthly_limit || 0)
  if (limit > 0) {
    const ist = new Date(Date.now() + 330 * 60_000)
    const start = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), 1) - 330 * 60_000).toISOString()
    const { data } = await admin.from('ai_usage').select('input_tokens, output_tokens').eq('tenant_id', tenantId).not('model', 'ilike', 'claude%').gte('created_at', start).limit(100000)
    const rows = (data ?? []) as { input_tokens: number; output_tokens: number }[]
    const spent = rows.reduce((t, r) => t + Number(r.input_tokens) * Number(cfg.price_in || 0) + Number(r.output_tokens) * Number(cfg.price_out || 0), 0) / 1e6
    if (spent >= limit) return { error: `This month’s AI limit (₹${limit}) is used up.` }
  }
  return { id: String(conn.id), key, model: String(cfg.model || 'gemini-flash-latest') }
}

type MediaSrc = { url: string; headers?: Record<string, string>; name: string }
/** a recording file (our storage path, or Zoom / BizDock Drive when BizDock kept no copy) → Gemini's Files API (streamed), ready to use */
async function toGemini(key: string, path: string | MediaSrc, size: number, mime: string) {
  const media: MediaSrc =
    typeof path === 'string'
      ? { url: `${SUPA_URL}/storage/v1/object/${REC_BUCKET}/${path}`, headers: { Authorization: `Bearer ${SERVICE_KEY}`, apikey: SERVICE_KEY }, name: path.split('/').pop() ?? 'recording' }
      : path
  if (!size && typeof path === 'string') {
    const info = await fetch(`${SUPA_URL}/storage/v1/object/info/${REC_BUCKET}/${path}`, { headers: { Authorization: `Bearer ${SERVICE_KEY}`, apikey: SERVICE_KEY } })
    const j = await info.json().catch(() => ({}))
    size = Number(j?.size ?? j?.metadata?.size ?? 0)
  }
  if (!size) throw new Error('could not read the file size')
  const start = await fetch(`https://generativelanguage.googleapis.com/upload/v1beta/files`, {
    method: 'POST',
    headers: {
      'x-goog-api-key': key,
      'X-Goog-Upload-Protocol': 'resumable',
      'X-Goog-Upload-Command': 'start',
      'X-Goog-Upload-Header-Content-Length': String(size),
      'X-Goog-Upload-Header-Content-Type': mime,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ file: { display_name: media.name } }),
  })
  const uploadUrl = start.headers.get('x-goog-upload-url')
  if (!start.ok || !uploadUrl) throw new Error(`Gemini upload: ${start.status} ${(await start.text()).slice(0, 200)}`)
  const src = await fetch(media.url, { headers: media.headers ?? {} })
  if (!src.ok || !src.body) throw new Error(`reading the recording: ${src.status}`)
  const up = await fetch(uploadUrl, {
    method: 'POST',
    headers: { 'Content-Length': String(size), 'X-Goog-Upload-Offset': '0', 'X-Goog-Upload-Command': 'upload, finalize' },
    body: src.body,
    duplex: 'half',
  } as RequestInit)
  const j = await up.json().catch(() => ({}))
  type GFile = { name: string; uri: string; state?: string; mimeType?: string }
  if (!up.ok || !j?.file?.uri) throw new Error(`Gemini upload: ${up.status} ${JSON.stringify(j).slice(0, 200)}`)
  let file = j.file as GFile
  for (let i = 0; i < 40 && file.state === 'PROCESSING'; i++) {
    await new Promise((r) => setTimeout(r, 3000))
    file = await (await fetch(`https://generativelanguage.googleapis.com/v1beta/${file.name}`, { headers: { 'x-goog-api-key': key } })).json()
  }
  if (file.state === 'FAILED') throw new Error('Gemini could not read the recording')
  return file
}

async function geminiJson(g: { key: string; model: string }, parts: unknown[], props: Record<string, unknown>) {
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(g.model)}:generateContent`, {
    method: 'POST',
    headers: { 'x-goog-api-key': g.key, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ role: 'user', parts }],
      generationConfig: { temperature: 0.2, maxOutputTokens: 60000, responseMimeType: 'application/json', responseSchema: { type: 'OBJECT', properties: props, required: Object.keys(props) } },
    }),
  })
  const d = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(d?.error?.message ? `Gemini: ${d.error.message}` : `Gemini error ${r.status}`)
  const text = ((d?.candidates?.[0]?.content?.parts ?? []) as { text?: string; thought?: boolean }[]).filter((p) => !p.thought).map((p) => p.text ?? '').join('')
  const u = d?.usageMetadata ?? {}
  let out: Record<string, string> = {}
  try {
    out = JSON.parse(text)
  } catch {
    throw new Error(`Gemini gave no usable answer (${d?.candidates?.[0]?.finishReason ?? 'empty'})`)
  }
  return { out, inTok: Number(u.promptTokenCount ?? 0), outTok: Number(u.candidatesTokenCount ?? 0) + Number(u.thoughtsTokenCount ?? 0) }
}

const extOf = (p: string) => p.split('.').pop()?.toLowerCase() ?? ''
const mimeOf = (p: string) => ({ mp4: 'video/mp4', m4a: 'audio/mp4', mp3: 'audio/mpeg', wav: 'audio/wav', webm: 'video/webm', mov: 'video/quicktime', ogg: 'audio/ogg', aac: 'audio/aac' })[extOf(p)] ?? 'application/octet-stream'

const CHECK_PROMPT = `Below is the transcript of a business meeting in India (Hindi, English or Hinglish in Roman script), written by another AI from the audio. Lines are "[mm:ss] Speaker: words".
Check it and return JSON with:
- "speakers": speaker labels to rename, [{"from": "<label exactly as in the transcript>", "to": "<the person's name>"}] — only when the transcript makes it clear who that speaker is (how they are addressed, introductions, what they say about themselves), using the attendees' names below when they match. Leave out labels you can't be sure of.
- "fixes": spelling mistakes in names of people, companies, brands, places and products, [{"from": "<exact text as in the transcript>", "to": "<corrected>"}] — the same mistake once (it is fixed everywhere). Only clear mistakes; never change, add or remove what anyone said, and never translate. At most 60.
- "summary": in simple English, Markdown bullets under these bold headings: **Purpose**, **Key points**, **What the client asked / objections**, **Prices and offers mentioned**, **Decisions**, **Next steps** (who does what, by when). Use the people's names. Use only what was said; write "—" where nothing was said.`

/**
 * Claude checks Gemini's transcript (speaker names, spellings) and writes the summary. Claude only answers with the
 * changes, which are applied here, so the words said stay exactly as Gemini wrote them. null = no Claude connected,
 * not enough time left, or no usable answer (Gemini's transcript and summary are kept).
 */
async function claudeCheck(admin: SupabaseClient, tenantId: string, transcript: string, names: string[], deadline: number) {
  const left = deadline - Date.now() - 20_000
  if (left < 45_000) return null
  const { data: conn } = await admin.from('integrations').select('id, config').eq('tenant_id', tenantId).eq('provider', 'claude').eq('is_enabled', true).order('updated_at', { ascending: false }).limit(1).maybeSingle()
  const cfg = (conn?.config ?? {}) as Record<string, string>
  const key = String(cfg.api_key ?? '').trim()
  if (!conn || !key) return null
  const model = String(cfg.model || 'claude-haiku-4-5')
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    signal: AbortSignal.timeout(Math.min(180_000, left)),
    body: JSON.stringify({
      model,
      max_tokens: 8000,
      system: `${CHECK_PROMPT}\n\nReply with one JSON object only (no text before or after it, no code fences), with the keys "speakers", "fixes" and "summary".`,
      messages: [{ role: 'user', content: `${names.length ? `Attendees (from Zoom): ${names.join(', ')}\n\n` : ''}TRANSCRIPT:\n${transcript.slice(0, 500_000)}` }],
    }),
  })
  const d = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(`Claude: ${d?.error?.message ?? r.status}`)
  await admin.from('ai_usage').insert({ tenant_id: tenantId, integration_id: String(conn.id), model, feature: 'meeting_transcript_fix', input_tokens: Number(d?.usage?.input_tokens ?? 0), output_tokens: Number(d?.usage?.output_tokens ?? 0), member_id: null })
  const text = ((d?.content ?? []) as { type: string; text?: string }[]).filter((x) => x.type === 'text').map((x) => x.text ?? '').join('')
  const a = text.indexOf('{')
  const b = text.lastIndexOf('}')
  let out: { speakers?: { from?: string; to?: string }[]; fixes?: { from?: string; to?: string }[]; summary?: string }
  try {
    out = JSON.parse(text.slice(a, b + 1))
  } catch {
    throw new Error('Claude gave no usable answer')
  }
  const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  let t = transcript
  for (const sp of out.speakers ?? []) {
    const from = String(sp.from ?? '').trim()
    const to = String(sp.to ?? '').trim()
    if (!from || !to || from === to || to.length > 60) continue
    // only the speaker label at the start of a line: "[12:30] Speaker 1:" → "[12:30] Atul:"
    t = t.replace(new RegExp(`^(\\[[^\\]]*\\]\\s*)${esc(from)}:`, 'gm'), `$1${to}:`)
  }
  for (const f of (out.fixes ?? []).slice(0, 60)) {
    const from = String(f.from ?? '')
    const to = String(f.to ?? '')
    if (from.trim().length < 3 || !to.trim() || from === to || to.length > from.length * 3 + 20) continue
    t = t.split(from).join(to)
  }
  return { transcript: t, summary: String(out.summary ?? '').trim() }
}

/**
 * Gemini didn't work (no key, quota used up, an error): Claude reads Zoom's own transcript (when Zoom made one: Zoom
 * account → Recording → "Create audio transcript"), names the speakers, fixes spellings and writes the summary.
 * Claude can't listen to audio, so without Zoom's transcript there is nothing to fall back on. false = not done.
 */
async function claudeFromZoom(admin: SupabaseClient, r: Row, deadline: number): Promise<boolean> {
  const zt = String(r.zoom_transcript ?? '').trim()
  if (!zt) return false
  const { data: att } = await admin
    .from('zoom_attendance')
    .select('name')
    .eq(r.meeting_id ? 'meeting_id' : 'event_id', r.meeting_id ?? r.event_id)
    .limit(200)
  const names = [...new Set(((att ?? []) as { name: string | null }[]).map((x) => String(x.name ?? '').trim()).filter((n) => n && !n.includes('@')))]
  const fixed = await claudeCheck(admin, String(r.tenant_id), zt, names, deadline)
  if (!fixed?.summary) return false
  await admin
    .from('meeting_recordings')
    .update({ transcript: fixed.transcript || null, summary: fixed.summary, ai_status: 'done', ai_error: null, ai_at: new Date().toISOString() })
    .eq('id', String(r.id))
  if (r.meeting_id && !r.note_added) {
    const { data: m } = await admin.from('meetings').select('lead_id, meeting_date, kind').eq('id', r.meeting_id).maybeSingle()
    if (m?.lead_id && m.kind !== 'team') {
      const day = new Date(`${m.meeting_date}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
      await admin.from('lead_activities').insert({ tenant_id: r.tenant_id, lead_id: m.lead_id, kind: 'note', note: `Meeting summary (${day}, from the recording)\n\n${fixed.summary}` })
      await admin.from('meeting_recordings').update({ note_added: true }).eq('id', String(r.id))
    }
  }
  return true
}

/** one claimed recording: copy its files, then the transcript and summary (and the note on the lead) */
/**
 * A meeting made from an imported Zoom recording (Auto-import recordings): its title becomes "<client> - <purpose>"
 * (4–6 words) from the AI summary and the transcript — only while it still has Zoom's own topic (a title someone
 * typed is kept).
 */
async function titleImported(admin: SupabaseClient, g: { id: string; key: string; model: string }, recId: string) {
  const { data: r } = await admin.from('meeting_recordings').select('tenant_id, meeting_id, title, summary, transcript').eq('id', recId).maybeSingle()
  if (!r?.meeting_id || !r.summary) return { skipped: 'no summary' }
  const { data: m } = await admin.from('meetings').select('id, title, zoom_import, assigned_to').eq('id', r.meeting_id).maybeSingle()
  if (!m?.zoom_import || String(m.title ?? '').trim() !== String(r.title ?? '').trim()) return { skipped: 'not imported or already titled' }
  const { data: host } = await admin.from('tenant_members').select('user_id').eq('id', m.assigned_to).maybeSingle()
  const { data: prof } = host?.user_id ? await admin.from('profiles').select('full_name').eq('id', host.user_id).maybeSingle() : { data: null }
  const hostName = String(prof?.full_name ?? '').trim()
  const prompt = `Below are the AI summary and the start of the transcript of a business meeting in India (Hindi, English or Hinglish).
Write the meeting's title, in English, as "<client name> - <purpose>", 4 to 6 words in all, e.g. "Dipankar Dey - Podcast proposal call" or "RK Enterprise - Automation demo".
- <client name>: the main outside person (or their company) this meeting was with — NOT the host${hostName ? ` (${hostName})` : ''} or his own team (Pride, Viral Sakhiya). Take the name from the transcript (speaker names, how people are addressed) and the summary. Spell it properly with capitals.
- If it was only the host's own team, use "Team" as the name.
- <purpose>: 2–4 words, what the meeting was for.
No quotes, no date, no full stop.

SUMMARY:
${String(r.summary).slice(0, 8000)}

TRANSCRIPT (start):
${String(r.transcript ?? '').slice(0, 12000)}`
  const res = await geminiJson(g, [{ text: prompt }], { title: { type: 'STRING' } })
  await admin.from('ai_usage').insert({ tenant_id: r.tenant_id, integration_id: g.id, model: g.model, feature: 'meeting_title', input_tokens: res.inTok, output_tokens: res.outTok, member_id: null })
  const title = String(res.out.title ?? '').replace(/["“”.]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 80)
  if (!title) return { skipped: 'no title' }
  await admin.from('meetings').update({ title }).eq('id', m.id).eq('zoom_import', true)
  return { title }
}

async function workRecording(admin: SupabaseClient, id: string, deadline: number) {
  const { data: r } = await admin.from('meeting_recordings').select('*').eq('id', id).maybeSingle()
  if (!r) return
  // 1. copy from Zoom
  if (r.copy_status === 'waiting') {
    try {
      const parent = r.meeting_id
        ? (await admin.from('meetings').select('zoom_account_id').eq('id', r.meeting_id).maybeSingle()).data
        : (await admin.from('events').select('zoom_account_id').eq('id', r.event_id).maybeSingle()).data
      // a meeting with a pasted Zoom link: the recording keeps its own Zoom account
      const a = await loadAccount(admin, r.zoom_account_id ?? parent?.zoom_account_id)
      if (!a) throw new Error('its Zoom account was removed or switched off')
      let files = (r.zoom_files ?? []) as Row[]
      // links saved from the webhook (rec/webhook_download/…) need the webhook's one-time download token, not our
      // account token (→ 401), so take fresh links from the Zoom API first
      if (r.zoom_uuid && files.some((f) => String(f.download_url ?? '').includes('webhook_download'))) {
        const rec = await zoom(a, 'GET', `/meetings/${uuidPath(String(r.zoom_uuid))}/recordings`)
        const fresh = ((rec.recording_files as Row[]) ?? []).filter((f) => f.download_url)
          .map((f) => ({ id: f.id, file_type: f.file_type, recording_type: f.recording_type, file_size: f.file_size, file_extension: f.file_extension, download_url: f.download_url }))
        if (fresh.length) {
          files = fresh
          await admin.from('meeting_recordings').update({ zoom_files: fresh }).eq('id', r.id)
        }
      }
      const withToken = async (u: unknown) => `${u}${String(u).includes('?') ? '&' : '?'}access_token=${await tokenFor(a)}`
      const d = new Date(r.recorded_at ?? r.created_at)
      const base = `${r.tenant_id}/${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${r.id}`
      const patch: Row = {}
      const notes: string[] = []
      // 'rec-no-storage' workspaces: nothing into BizDock's storage — BizDock Drive keeps the files, the AI reads them from Zoom
      const keep = !(await tenantHas(admin, r.tenant_id, 'rec-no-storage'))
      const audio = files.find((f) => f.file_type === 'M4A')
      if (audio && keep) {
        patch.audio_size = (await streamToStorage(await withToken(audio.download_url), `${base}-audio.m4a`, 'audio/mp4')) || Number(audio.file_size) || null
        patch.audio_path = `${base}-audio.m4a`
      }
      const videos = files.filter((f) => f.file_type === 'MP4')
      const video = VIDEO_PREF.map((t) => videos.find((f) => f.recording_type === t)).find(Boolean) ?? videos[0]
      if (video && keep) {
        try {
          patch.video_size = (await streamToStorage(await withToken(video.download_url), `${base}-video.mp4`, 'video/mp4')) || Number(video.file_size) || null
          patch.video_path = `${base}-video.mp4`
        } catch (e) {
          // the audio is enough for the transcript; the video can be retried later
          if (!audio) throw e
          notes.push(`Video not copied: ${(e as Error).message}`)
        }
      }
      // Zoom's own transcript is kept as it is (the Transcript tab); the AI transcript is still made from the audio
      // (Gemini, then checked by Claude)
      const zt = files.find((f) => f.file_type === 'TRANSCRIPT')
      if (zt) {
        try {
          const res = await fetch(await withToken(zt.download_url))
          if (res.ok) patch.zoom_transcript = vttText(await res.text()) || null
        } catch {
          // only a nice-to-have
        }
      }
      await admin.from('meeting_recordings').update({ ...patch, copy_status: 'done', copy_error: notes.join(' · ') || null }).eq('id', id)
      Object.assign(r, patch, { copy_status: 'done' })
    } catch (e) {
      const tries = Number(r.copy_tries) + 1
      await admin.from('meeting_recordings').update({ copy_tries: tries, copy_error: (e as Error).message.slice(0, 300), copy_status: tries >= 5 ? 'error' : 'waiting' }).eq('id', id)
      return
    }
  }
  // 2. transcript and summary
  if (r.copy_status !== 'done' || r.ai_status !== 'waiting' || Date.now() > deadline - 150_000) return
  const g = await geminiFor(admin, r.tenant_id)
  if ('error' in g) {
    // no Gemini: Claude from Zoom's own transcript, when there is one
    if (await claudeFromZoom(admin, r, deadline).catch((e) => (console.log('claude from zoom', (e as Error).message), false))) return
    await admin.from('meeting_recordings').update({ ai_status: 'skipped', ai_error: g.error }).eq('id', id)
    return
  }
  let gfile: { name: string; uri: string; mimeType?: string } | null = null
  try {
    let transcript = String(r.transcript ?? '').trim()
    let summary = ''
    let inTok = 0
    let outTok = 0
    let names: string[] = []
    if (transcript) {
      const res = await geminiJson(g, [{ text: SUMMARY_PROMPT + transcript.slice(0, 600_000) }], { summary: { type: 'STRING' } })
      summary = String(res.out.summary ?? '')
      inTok = res.inTok
      outTok = res.outTok
    } else {
      const path = String(r.audio_path || r.video_path || '')
      // BizDock kept no copy ('rec-no-storage', or removed once in BizDock Drive): the audio from Zoom, else BizDock Drive
      const remote = path ? null : await remoteMedia(admin, r)
      if (!path && !remote) {
        if (r.source === 'zoom') throw new Error('The recording isn’t on Zoom or in BizDock Drive yet.')
        await admin.from('meeting_recordings').update({ ai_status: 'skipped', ai_error: 'No recording file to read (a link only).' }).eq('id', id)
        return
      }
      const mime = remote ? remote.mime : mimeOf(path)
      const gf = remote
        ? await toGemini(g.key, remote.src, remote.size, remote.mime)
        : await toGemini(g.key, path, Number((r.audio_path ? r.audio_size : r.video_size) ?? 0), mime)
      gfile = gf
      // who was there (Zoom's attendance), so the speakers get names instead of "Speaker 1"
      const { data: att } = await admin
        .from('zoom_attendance')
        .select('name')
        .eq(r.meeting_id ? 'meeting_id' : 'event_id', r.meeting_id ?? r.event_id)
        .limit(200)
      names = [...new Set(((att ?? []) as { name: string | null }[]).map((x) => String(x.name ?? '').trim()).filter((n) => n && !n.includes('@')))]
      const who = names.length
        ? `\n\nPeople in this meeting (from Zoom's attendance): ${names.join(', ')}. Name each speaker with one of these names whenever you can tell who is speaking — from how they are addressed ("Atul sir"), introductions, their role in the talk, or their voice staying the same through the call. Keep the same name for the same voice all through. Use "Speaker 1" / "Speaker 2" only for a voice you cannot match to anyone.`
        : ''
      const res = await geminiJson(g, [{ file_data: { mime_type: gf.mimeType ?? mime, file_uri: gf.uri } }, { text: REC_PROMPT + who }], { transcript: { type: 'STRING' }, summary: { type: 'STRING' } })
      transcript = String(res.out.transcript ?? '')
      summary = String(res.out.summary ?? '')
      inTok = res.inTok
      outTok = res.outTok
      await admin.from('ai_usage').insert({ tenant_id: r.tenant_id, integration_id: g.id, model: g.model, feature: 'meeting_transcript', input_tokens: inTok, output_tokens: outTok, member_id: null })
      inTok = 0
      outTok = 0
      // Claude reads Gemini's transcript: fixes speaker names and spellings (not what was said) and writes the summary
      if (transcript) {
        const fixed = await claudeCheck(admin, r.tenant_id, transcript, names, deadline).catch((e) => {
          console.log('claude check', (e as Error).message)
          return null
        })
        if (fixed) {
          transcript = fixed.transcript
          if (fixed.summary) summary = fixed.summary
        }
      }
    }
    if (inTok || outTok) await admin.from('ai_usage').insert({ tenant_id: r.tenant_id, integration_id: g.id, model: g.model, feature: 'meeting_summary', input_tokens: inTok, output_tokens: outTok, member_id: null })
    await admin.from('meeting_recordings').update({ transcript: transcript || null, summary: summary || null, ai_status: 'done', ai_error: null, ai_at: new Date().toISOString() }).eq('id', id)
    // an imported recording's meeting: "<client> - <purpose>" as its title
    if (summary) await titleImported(admin, g, id).catch((e) => console.log('title', (e as Error).message))
    // the summary as a note on the meeting's lead (once)
    if (summary && r.meeting_id && !r.note_added) {
      const { data: m } = await admin.from('meetings').select('lead_id, meeting_date, kind').eq('id', r.meeting_id).maybeSingle()
      if (m?.lead_id && m.kind !== 'team') {
        const day = new Date(`${m.meeting_date}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
        await admin.from('lead_activities').insert({ tenant_id: r.tenant_id, lead_id: m.lead_id, kind: 'note', note: `Meeting summary (${day}, from the recording)\n\n${summary}` })
        await admin.from('meeting_recordings').update({ note_added: true }).eq('id', id)
      }
    }
  } catch (e) {
    // Gemini failed (quota used up, key, the file): Claude from Zoom's own transcript, when there is one
    if (await claudeFromZoom(admin, r, deadline).catch((e2) => (console.log('claude from zoom', (e2 as Error).message), false))) return
    const tries = Number(r.ai_tries) + 1
    await admin.from('meeting_recordings').update({ ai_tries: tries, ai_error: (e as Error).message.slice(0, 300), ai_status: tries >= 3 ? 'error' : 'waiting' }).eq('id', id)
  } finally {
    if (gfile?.name) await fetch(`https://generativelanguage.googleapis.com/v1beta/${gfile.name}`, { method: 'DELETE', headers: { 'x-goog-api-key': g.key } }).catch(() => null)
  }
}

// ---------------- handler ----------------
// ---------------- recordings → the client's Google Drive (Zoom accounts with "Save recordings in Google Drive") ----------------
const NICE: Record<string, string> = {
  shared_screen_with_speaker_view: 'Screen with speaker',
  'shared_screen_with_speaker_view(CC)': 'Screen with speaker (captions)',
  shared_screen_with_gallery_view: 'Screen with gallery',
  speaker_view: 'Speaker view',
  active_speaker: 'Active speaker',
  gallery_view: 'Gallery view',
  shared_screen: 'Screen share',
  audio_only: 'Audio',
  audio_transcript: 'Transcript',
  chat_file: 'Chat',
  closed_caption: 'Captions',
  timeline: 'Timeline',
  summary: 'Summary',
  poll: 'Poll results',
}
const MIME: Record<string, string> = { mp4: 'video/mp4', m4a: 'audio/mp4', vtt: 'text/vtt', txt: 'text/plain', json: 'application/json', csv: 'text/csv' }
const monthName = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** a recording to copy: its files (every file Zoom has; else what BizDock kept) → drive_copy_files */
async function driveFind(admin: SupabaseClient, c: { recording_id: string; tenant_id: string; zoom_account_id: string; drive_integration_id: string }) {
  const { data: r } = await admin.from('meeting_recordings').select('*').eq('id', c.recording_id).maybeSingle()
  if (!r) return
  const files: { source_key: string; name: string; mime: string | null; size: number | null; source_url: string }[] = []
  const a = await loadAccount(admin, c.zoom_account_id)
  let gone = false
  if (a && r.zoom_uuid) {
    try {
      const rec = await zoom(a, 'GET', `/meetings/${uuidPath(String(r.zoom_uuid))}/recordings`)
      const list = ((rec.recording_files as Row[]) ?? []).filter((f) => f.download_url && (!f.status || f.status === 'completed'))
      // each person's own audio (Zoom: "Record a separate audio file for each participant")
      const people = ((rec.participant_audio_files as Row[]) ?? []).filter((f) => f.download_url && (!f.status || f.status === 'completed'))
      // Zoom's own file names: GMT<start, UTC>_Recording<view>.<ext>
      const st = new Date(String(rec.start_time ?? r.recorded_at ?? r.created_at))
      const p2 = (n: number) => String(n).padStart(2, '0')
      const base = `GMT${st.getUTCFullYear()}${p2(st.getUTCMonth() + 1)}${p2(st.getUTCDate())}-${p2(st.getUTCHours())}${p2(st.getUTCMinutes())}${p2(st.getUTCSeconds())}_Recording`
      const seen = new Map<string, number>()
      const add = (f: Row, name: string) => {
        const n = (seen.get(name) ?? 0) + 1
        seen.set(name, n)
        const ext = name.slice(name.lastIndexOf('.') + 1)
        const unique = n > 1 ? name.replace(/(\.[^.]+)$/, `_${n}$1`) : name
        files.push({ source_key: String(f.id ?? `${f.file_type}-${files.length}`), name: unique, mime: MIME[ext] ?? null, size: Number(f.file_size) || null, source_url: String(f.download_url) })
      }
      for (const f of list) {
        const ext = String(f.file_extension ?? f.file_type ?? 'bin').toLowerCase()
        const type = String(f.recording_type ?? '')
        const name =
          type === 'audio_only' ? `${base}.m4a`
          : type === 'audio_transcript' ? `${base}.transcript.vtt`
          : type === 'chat_file' ? `${base}.chat.txt`
          : type === 'closed_caption' ? `${base}.cc.vtt`
          : type === 'timeline' ? `${base}.timeline.json`
          : `${base}_${(NICE[type] ?? type ?? String(f.file_type ?? 'file')).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')}.${ext}`
        add(f, name)
      }
      people.forEach((f, i) => add(f, `${base}_separate${i + 1}${f.file_name ? `_${String(f.file_name).replace(/[\\/:*?"<>|]+/g, '').slice(0, 60)}` : ''}.m4a`))
      if (!list.length) gone = true
    } catch (e) {
      if (e instanceof ZoomError && (e.status === 404 || e.code === 3301)) gone = true
      else {
        await admin.from('meeting_recordings').update({ drive_error: (e as Error).message.slice(0, 300) }).eq('id', r.id)
        return
      }
    }
  } else gone = true
  // not on Zoom any more: the copies BizDock kept (video / audio, transcript, summary)
  if (gone) {
    if (r.video_path) files.push({ source_key: 'bizdock-video', name: 'Video.mp4', mime: 'video/mp4', size: Number(r.video_size) || null, source_url: `storage:${r.video_path}` })
    if (r.audio_path) files.push({ source_key: 'bizdock-audio', name: 'Audio.m4a', mime: 'audio/mp4', size: Number(r.audio_size) || null, source_url: `storage:${r.audio_path}` })
    if (r.transcript) files.push({ source_key: 'bizdock-transcript', name: 'Transcript.txt', mime: 'text/plain', size: null, source_url: 'text:transcript' })
    if (r.summary) files.push({ source_key: 'bizdock-summary', name: 'Summary.txt', mime: 'text/plain', size: null, source_url: 'text:summary' })
  }
  if (!files.length) {
    await admin.from('meeting_recordings').update({ drive_status: 'gone', drive_error: 'No recording files on Zoom or in BizDock any more.' }).eq('id', r.id)
    return
  }
  const { error } = await admin
    .from('drive_copy_files')
    .upsert(files.map((f) => ({ ...f, tenant_id: r.tenant_id, recording_id: r.id })), { onConflict: 'recording_id,source_key', ignoreDuplicates: true })
  if (error) {
    await admin.from('meeting_recordings').update({ drive_error: error.message.slice(0, 300) }).eq('id', r.id)
    return
  }
  await admin.from('meeting_recordings').update({ drive_status: 'waiting', drive_error: null, drive_integration_id: c.drive_integration_id }).eq('id', r.id)
}

/** one file → Drive: a resumable upload streamed from Zoom (or BizDock's copy); a cut-off one carries on next time */
async function driveCopy(admin: SupabaseClient, fileId: string, deadline: number) {
  const { data: f } = await admin.from('drive_copy_files').select('*').eq('id', fileId).maybeSingle()
  if (!f || !['waiting', 'copying'].includes(f.status)) return
  const { data: r } = await admin.from('meeting_recordings').select('*').eq('id', f.recording_id).maybeSingle()
  const failed = async (msg: string) => {
    const tries = Number(f.tries) + 1
    await admin.from('drive_copy_files').update({ tries, error: msg.slice(0, 300), status: tries >= 5 ? 'error' : 'copying', updated_at: new Date().toISOString() }).eq('id', f.id)
    if (tries >= 5 && r) await admin.from('meeting_recordings').update({ drive_status: 'error', drive_error: `${f.name}: ${msg}`.slice(0, 300) }).eq('id', r.id)
  }
  if (!r) return failed('The recording was removed.')
  try {
    // the Drive the Zoom account picked (when the recording was found)
    const { data: conn } = await admin
      .from('integrations')
      .select('id')
      .eq('id', String(r.drive_integration_id ?? ''))
      .eq('tenant_id', f.tenant_id)
      .eq('provider', 'google_drive')
      .eq('status', 'connected')
      .maybeSingle()
    if (!conn) throw new Error('Its Google Drive isn’t connected any more.')
    const token = await googleToken(admin, conn.id)
    // its folder: <the Zoom account's folder, else My Drive> / BizDock / Zoom / <the meeting's title in BizDock · date, time>
    let folder = r.drive_folder_id as string | null
    if (!folder) {
      const parent = (
        r.meeting_id
          ? (await admin.from('meetings').select('zoom_account_id, title, lead:leads(first_name, last_name)').eq('id', r.meeting_id).maybeSingle()).data
          : (await admin.from('events').select('zoom_account_id, title').eq('id', r.event_id).maybeSingle()).data
      ) as { zoom_account_id?: string; title?: string | null; lead?: { first_name?: string; last_name?: string } | null } | null
      const { data: acc } = await admin.from('integrations').select('label, config').eq('id', r.zoom_account_id ?? parent?.zoom_account_id ?? '').maybeSingle()
      // the meeting's title in BizDock (after the recording, AI names it by the lead / attendees), else the lead, else Zoom's topic
      const who = [parent?.lead?.first_name, parent?.lead?.last_name].filter(Boolean).join(' ')
      const title = String(parent?.title || (who ? `Meeting with ${who}` : '') || r.title || 'Zoom meeting').replace(/[\\/]+/g, '-').slice(0, 140)
      const picked = String((acc?.config as Record<string, string> | null)?.drive_folder_id ?? '').replace(/[^\w-]/g, '')
      const at = new Date(Date.parse(String(r.recorded_at ?? r.created_at)) + 330 * 60_000)
      const day = `${String(at.getUTCDate()).padStart(2, '0')} ${monthName[at.getUTCMonth()]} ${at.getUTCFullYear()}`
      const h = at.getUTCHours()
      const hm = `${String(h % 12 || 12).padStart(2, '0')}.${String(at.getUTCMinutes()).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`
      const meetingFolder = `${title} · ${day}, ${hm}`
      // <the picked folder (else My Drive)> / BizDock / Zoom / <meeting>
      folder = picked
        ? await ensureFolder(admin, f.tenant_id, token, ['BizDock', 'Zoom', meetingFolder], conn.id, picked)
        : await ensureFolder(admin, f.tenant_id, token, ['BizDock', 'Zoom', meetingFolder], conn.id)
      await admin.from('meeting_recordings').update({ drive_folder_id: folder, drive_status: 'copying' }).eq('id', r.id)
    }
    const src = String(f.source_url)

    // already in that folder (a copy made before, or the client's own): not again
    const esc = String(f.name).replace(/\\/g, '\\\\').replace(/'/g, "\\'")
    const have = await fetch(
      `https://www.googleapis.com/drive/v3/files?${new URLSearchParams({ q: `name='${esc}' and '${folder}' in parents and trashed=false`, fields: 'files(id)', pageSize: '1', supportsAllDrives: 'true', includeItemsFromAllDrives: 'true' })}`,
      { headers: { Authorization: `Bearer ${token}` } },
    )
      .then((x) => x.json())
      .catch(() => ({}))
    if (have?.files?.[0]?.id && !f.upload_url) {
      await admin.from('drive_copy_files').update({ status: 'done', drive_file_id: have.files[0].id, error: null, updated_at: new Date().toISOString() }).eq('id', f.id)
      const { data: left } = await admin.from('drive_copy_files').select('id').eq('recording_id', r.id).neq('status', 'done').limit(1)
      if (!left?.length) await admin.from('meeting_recordings').update({ drive_status: 'done', drive_error: null, drive_at: new Date().toISOString() }).eq('id', r.id)
      return
    }

    // small text: straight in one go
    if (src.startsWith('text:')) {
      const text = String(src === 'text:summary' ? (r.summary ?? '') : (r.transcript ?? ''))
      const url = await uploadSession(token, { name: f.name, parents: [folder], mimeType: 'text/plain' }, new TextEncoder().encode(text).length || null)
      const up = await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'text/plain' }, body: text })
      const d = await up.json().catch(() => ({}))
      if (!up.ok || !d.id) throw new Error(d?.error?.message ?? `Google Drive error ${up.status}`)
      await admin.from('drive_copy_files').update({ status: 'done', drive_file_id: d.id, error: null, updated_at: new Date().toISOString() }).eq('id', f.id)
    } else {
      // the source: Zoom (with the account's token) or BizDock's storage copy
      const fetchSource = async (from: number) => {
        const headers: Record<string, string> = from > 0 ? { Range: `bytes=${from}-` } : {}
        if (src.startsWith('storage:')) {
          return await fetch(`${SUPA_URL}/storage/v1/object/${REC_BUCKET}/${src.slice(8)}`, { headers: { ...headers, Authorization: `Bearer ${SERVICE_KEY}`, apikey: SERVICE_KEY } })
        }
        const parent = r.meeting_id
          ? (await admin.from('meetings').select('zoom_account_id').eq('id', r.meeting_id).maybeSingle()).data
          : (await admin.from('events').select('zoom_account_id').eq('id', r.event_id).maybeSingle()).data
        const a = await loadAccount(admin, r.zoom_account_id ?? parent?.zoom_account_id)
        if (!a) throw new Error('its Zoom account was removed or switched off')
        return await fetch(`${src}${src.includes('?') ? '&' : '?'}access_token=${await tokenFor(a)}`, { headers })
      }
      let size = Number(f.size) || 0
      let url = f.upload_url as string | null
      let from = 0
      if (url && size) {
        const st = await uploadStatus(url, size)
        if (st.id) {
          await admin.from('drive_copy_files').update({ status: 'done', drive_file_id: st.id, bytes_done: size, error: null, updated_at: new Date().toISOString() }).eq('id', f.id)
          url = null
        } else if (st.gone) url = null
        else from = st.offset
      }
      const { data: now } = await admin.from('drive_copy_files').select('status').eq('id', f.id).maybeSingle()
      if (now?.status !== 'done') {
        let res = await fetchSource(from)
        if (!res.ok || !res.body) throw new Error(`download answered ${res.status}`)
        // the server ignored the range: start over
        if (from > 0 && res.status !== 206) {
          await res.body.cancel()
          from = 0
          url = null
          res = await fetchSource(0)
          if (!res.ok || !res.body) throw new Error(`download answered ${res.status}`)
        }
        if (!size) size = Number(res.headers.get('content-length')) || 0
        if (!size || (from === 0 && size < 8 * 1024 * 1024)) {
          // small files (and unknown sizes): read them whole, then one upload with their real length
          // (Zoom's file_size for some small files, e.g. the AI Summary JSON, isn't the size it sends → Drive answered 400)
          const buf = new Uint8Array(await res.arrayBuffer())
          size = buf.length
          const u = await uploadSession(token, { name: f.name, parents: [folder], ...(f.mime ? { mimeType: f.mime } : {}) }, size || null)
          const up = await fetch(u, { method: 'PUT', body: buf })
          const d = await up.json().catch(() => ({}))
          if (!up.ok || !d.id) throw new Error(d?.error?.message ?? `Google Drive error ${up.status}`)
          await admin.from('drive_copy_files').update({ status: 'done', drive_file_id: d.id, size, bytes_done: size, error: null, updated_at: new Date().toISOString() }).eq('id', f.id)
        } else {
          if (!url) {
            url = await uploadSession(token, { name: f.name, parents: [folder], ...(f.mime ? { mimeType: f.mime } : {}) }, size)
            from = 0
          }
          await admin.from('drive_copy_files').update({ status: 'copying', upload_url: url, size, bytes_done: from, updated_at: new Date().toISOString() }).eq('id', f.id)
          // stream the rest; stopped before the time runs out (the next run carries on from what Google has)
          const stop = new AbortController()
          const timer = setTimeout(() => stop.abort(), Math.max(10_000, deadline - Date.now() - 20_000))
          try {
            const up = await fetch(url, {
              method: 'PUT',
              headers: { 'Content-Length': String(size - from), 'Content-Range': `bytes ${from}-${size - 1}/${size}`, ...(f.mime ? { 'Content-Type': f.mime } : {}) },
              body: res.body,
              signal: stop.signal,
              duplex: 'half',
            } as RequestInit)
            const d = await up.json().catch(() => ({}))
            if (!up.ok || !d.id) throw new Error(d?.error?.message ?? `Google Drive answered ${up.status}`)
            await admin.from('drive_copy_files').update({ status: 'done', drive_file_id: d.id, bytes_done: size, error: null, updated_at: new Date().toISOString() }).eq('id', f.id)
          } catch (e) {
            if (stop.signal.aborted) {
              // not a failure: carries on next run
              const st = await uploadStatus(url, size)
              await admin.from('drive_copy_files').update({ bytes_done: st.offset, updated_at: new Date().toISOString() }).eq('id', f.id)
              return
            }
            throw e
          } finally {
            clearTimeout(timer)
          }
        }
      }
    }
    // every file of the recording in Drive → done
    const { data: left } = await admin.from('drive_copy_files').select('id').eq('recording_id', r.id).neq('status', 'done').limit(1)
    if (!left?.length) await admin.from('meeting_recordings').update({ drive_status: 'done', drive_error: null, drive_at: new Date().toISOString() }).eq('id', r.id)
  } catch (e) {
    await failed((e as Error).message)
  }
}

// ---------------- BizDock Drive (BizDock's own Google Drive: a copy of every client's recordings) ----------------
// <root>/<client>/<Zoom | Callyzer Recording | AI Call Recording>/<yyyy-mm>/[<meeting>/]<file>. The run (bz_work, every 2
// minutes): list new meeting recordings' files (every file Zoom has, else BizDock's copy), copy files (new before old),
// check each copy against BizDock's own (checksum), and — when the admin turned it on — remove BizDock's copy.
type BzRun = { token: string; root: string; folders: Map<string, string>; tenants: Map<string, string> }

/** a client's folder in BizDock Drive (by the client's id: a renamed workspace keeps its folder) */
async function bzTenantFolder(admin: SupabaseClient, run: BzRun, tenantId: string): Promise<string> {
  const memo = run.tenants.get(tenantId)
  if (memo) return memo
  const { data: row } = await admin.from('platform_drive_tenants').select('folder_id').eq('tenant_id', tenantId).maybeSingle()
  let stale: string | null = null
  if (row?.folder_id && !String(row.folder_id).startsWith('pending:')) {
    const f = await drive(run.token, `/files/${row.folder_id}?fields=id,trashed,parents`).catch(() => null)
    if (f?.id && !f.trashed && (f.parents ?? []).includes(run.root)) {
      run.tenants.set(tenantId, row.folder_id)
      return row.folder_id
    }
    stale = row.folder_id
  }
  // only one run makes a client's folder: the others wait for it
  let claim = String((await admin.rpc('bz_tenant_folder_claim', { p_tenant: tenantId, p_stale: stale })).data ?? 'create')
  for (let i = 0; claim === 'wait' && i < 30; i++) {
    await new Promise((r) => setTimeout(r, 1000))
    const { data: now } = await admin.from('platform_drive_tenants').select('folder_id').eq('tenant_id', tenantId).maybeSingle()
    if (now?.folder_id && !String(now.folder_id).startsWith('pending:')) claim = String(now.folder_id)
  }
  if (claim === 'wait') throw new Error('The client’s folder is still being made: tried again next run.')
  if (claim !== 'create') {
    run.tenants.set(tenantId, claim)
    return claim
  }
  const { data: t } = await admin.from('tenants').select('name').eq('id', tenantId).maybeSingle()
  const name = String(t?.name ?? tenantId).replace(/[\\/]+/g, '-').trim().slice(0, 150) || tenantId
  const esc = name.replace(/\\/g, '\\\\').replace(/'/g, "\\'")
  // a folder with this name already there: the oldest one
  const found = await drive(run.token, `/files?${new URLSearchParams({ q: `name='${esc}' and '${run.root}' in parents and mimeType='application/vnd.google-apps.folder' and trashed=false`, fields: 'files(id)', orderBy: 'createdTime', pageSize: '1' })}`)
  const id = found.files?.[0]?.id ?? (await drive(run.token, '/files?fields=id', { method: 'POST', body: JSON.stringify({ name, mimeType: 'application/vnd.google-apps.folder', parents: [run.root] }) })).id
  await admin.from('platform_drive_tenants').upsert({ tenant_id: tenantId, folder_id: id, name })
  run.tenants.set(tenantId, id)
  return id
}

/** the folder of a file: <client>/<parts…> (made when missing) */
async function bzFolder(admin: SupabaseClient, run: BzRun, tenantId: string, parts: string[]): Promise<string> {
  const key = `${tenantId}/${parts.join('/')}`
  const memo = run.folders.get(key)
  if (memo) return memo
  const base = await bzTenantFolder(admin, run, tenantId)
  const id = await ensureFolder(admin, tenantId, run.token, parts, 'bizdock', base)
  run.folders.set(key, id)
  return id
}

/** a meeting recording's folder name: the meeting's title in BizDock · date, time (India) */
async function meetingFolderName(admin: SupabaseClient, r: Row) {
  const parent = (
    r.meeting_id
      ? (await admin.from('meetings').select('title, lead:leads(first_name, last_name)').eq('id', String(r.meeting_id)).maybeSingle()).data
      : (await admin.from('events').select('title').eq('id', String(r.event_id)).maybeSingle()).data
  ) as { title?: string | null; lead?: { first_name?: string; last_name?: string } | null } | null
  const who = [parent?.lead?.first_name, parent?.lead?.last_name].filter(Boolean).join(' ')
  const title = String(parent?.title || (who ? `Meeting with ${who}` : '') || r.title || 'Zoom meeting').replace(/[\\/]+/g, '-').slice(0, 140)
  const at = new Date(Date.parse(String(r.recorded_at ?? r.created_at)) + 330 * 60_000)
  const day = `${String(at.getUTCDate()).padStart(2, '0')} ${monthName[at.getUTCMonth()]} ${at.getUTCFullYear()}`
  const h = at.getUTCHours()
  const hm = `${String(h % 12 || 12).padStart(2, '0')}.${String(at.getUTCMinutes()).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`
  return { name: `${title} · ${day}, ${hm}`, month: at.toISOString().slice(0, 7) }
}

/** a meeting recording → its files in the list: every file Zoom has (straight from Zoom), else BizDock's own copy */
async function bzList(admin: SupabaseClient, recId: string, migrateOld: boolean, connectedAt: string | null) {
  const { data: r } = await admin.from('meeting_recordings').select('*').eq('id', recId).maybeSingle()
  if (!r) return
  const { name: meetingFolder, month } = await meetingFolderName(admin, r)
  const folder = ['Zoom', month, meetingFolder]
  const old = !!connectedAt && Date.parse(String(r.created_at)) < Date.parse(connectedAt)
  // BizDock's own copies are these Zoom files (the copy step's picks): for checking and Remove BizDock's copy
  const zf = ((r.zoom_files ?? []) as Row[]).filter((f) => f.id)
  const mp4 = zf.filter((f) => f.file_type === 'MP4')
  const ourVideo = VIDEO_PREF.map((t) => mp4.find((f) => f.recording_type === t)).find(Boolean) ?? mp4[0]
  const ourAudio = zf.find((f) => f.file_type === 'M4A')
  const files: Row[] = []
  let gone = r.zoom_deleted_at != null || !r.zoom_uuid
  if (!gone) {
    const parent = r.meeting_id
      ? (await admin.from('meetings').select('zoom_account_id').eq('id', r.meeting_id).maybeSingle()).data
      : (await admin.from('events').select('zoom_account_id').eq('id', r.event_id).maybeSingle()).data
    const a = await loadAccount(admin, r.zoom_account_id ?? parent?.zoom_account_id)
    if (!a) gone = true
    else {
      try {
        const rec = await zoom(a, 'GET', `/meetings/${uuidPath(String(r.zoom_uuid))}/recordings`)
        const list = ((rec.recording_files as Row[]) ?? []).filter((f) => f.download_url && (!f.status || f.status === 'completed'))
        const people = ((rec.participant_audio_files as Row[]) ?? []).filter((f) => f.download_url && (!f.status || f.status === 'completed'))
        const st = new Date(String(rec.start_time ?? r.recorded_at ?? r.created_at))
        const p2 = (n: number) => String(n).padStart(2, '0')
        const base = `GMT${st.getUTCFullYear()}${p2(st.getUTCMonth() + 1)}${p2(st.getUTCDate())}-${p2(st.getUTCHours())}${p2(st.getUTCMinutes())}${p2(st.getUTCSeconds())}_Recording`
        const seen = new Map<string, number>()
        const add = (f: Row, name: string) => {
          const n = (seen.get(name) ?? 0) + 1
          seen.set(name, n)
          const ext = name.slice(name.lastIndexOf('.') + 1)
          const unique = n > 1 ? name.replace(/(\.[^.]+)$/, `_${n}$1`) : name
          const isVideo = ourVideo && r.video_path && String(f.id) === String(ourVideo.id)
          const isAudio = ourAudio && r.audio_path && String(f.id) === String(ourAudio.id)
          files.push({
            source_key: String(f.id ?? `${f.file_type}-${files.length}`),
            name: unique,
            mime: MIME[ext] ?? null,
            size: Number(f.file_size) || null,
            source_url: String(f.download_url),
            local_path: isVideo ? `${REC_BUCKET}/${r.video_path}` : isAudio ? `${REC_BUCKET}/${r.audio_path}` : null,
            local_kind: isVideo ? 'video' : isAudio ? 'audio' : null,
          })
        }
        for (const f of list) {
          const ext = String(f.file_extension ?? f.file_type ?? 'bin').toLowerCase()
          const type = String(f.recording_type ?? '')
          const name =
            type === 'audio_only' ? `${base}.m4a`
            : type === 'audio_transcript' ? `${base}.transcript.vtt`
            : type === 'chat_file' ? `${base}.chat.txt`
            : type === 'closed_caption' ? `${base}.cc.vtt`
            : type === 'timeline' ? `${base}.timeline.json`
            : `${base}_${(NICE[type] ?? type ?? String(f.file_type ?? 'file')).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')}.${ext}`
          add(f, name)
        }
        people.forEach((f, i) => add(f, `${base}_separate${i + 1}${f.file_name ? `_${String(f.file_name).replace(/[\\/:*?"<>|]+/g, '').slice(0, 60)}` : ''}.m4a`))
        if (!list.length) gone = true
      } catch (e) {
        if (e instanceof ZoomError && (e.status === 404 || e.code === 3301)) gone = true
        else {
          await admin.from('meeting_recordings').update({ bz_error: (e as Error).message.slice(0, 300) }).eq('id', r.id)
          return
        }
      }
    }
  }
  if (gone) {
    files.length = 0
    if (r.video_path) files.push({ source_key: 'bizdock-video', name: 'Video.mp4', mime: 'video/mp4', size: Number(r.video_size) || null, source_url: `bucket:${REC_BUCKET}/${r.video_path}`, local_path: `${REC_BUCKET}/${r.video_path}`, local_kind: 'video' })
    if (r.audio_path) files.push({ source_key: 'bizdock-audio', name: 'Audio.m4a', mime: 'audio/mp4', size: Number(r.audio_size) || null, source_url: `bucket:${REC_BUCKET}/${r.audio_path}`, local_path: `${REC_BUCKET}/${r.audio_path}`, local_kind: 'audio' })
  }
  // BizDock's transcript and summary go along too
  if (r.transcript) files.push({ source_key: 'bizdock-transcript', name: 'AI Transcript.txt', mime: 'text/plain', size: null, source_url: 'text:transcript', local_path: null, local_kind: null })
  if (r.summary) files.push({ source_key: 'bizdock-summary', name: 'AI Summary.txt', mime: 'text/plain', size: null, source_url: 'text:summary', local_path: null, local_kind: null })
  if (!files.some((f) => !String(f.source_url).startsWith('text:'))) {
    await admin.from('meeting_recordings').update({ bz_status: 'error', bz_error: 'No recording files on Zoom or in BizDock.' }).eq('id', r.id)
    return
  }
  const { error } = await admin
    .from('backup_files')
    .upsert(
      files.map((f) => ({ ...f, tenant_id: r.tenant_id, kind: 'zoom', source_table: 'meeting_recordings', source_id: r.id, folder, old })),
      { onConflict: 'source_table,source_id,source_key', ignoreDuplicates: true },
    )
  if (error) {
    await admin.from('meeting_recordings').update({ bz_error: error.message.slice(0, 300) }).eq('id', r.id)
    return
  }
  await admin.from('meeting_recordings').update({ bz_status: 'listed', bz_error: null }).eq('id', r.id)
  void migrateOld
}

/** every file of a meeting recording copied (or given up) → its state */
async function bzRecordingState(admin: SupabaseClient, recId: string) {
  const { data: rows } = await admin.from('backup_files').select('status, tries, drive_file_id, folder').eq('source_table', 'meeting_recordings').eq('source_id', recId)
  const list = (rows ?? []) as { status: string; tries: number }[]
  if (!list.length || list.some((x) => x.status !== 'done' && x.tries < 5)) return
  const failed = list.filter((x) => x.status !== 'done').length
  await admin
    .from('meeting_recordings')
    .update(failed ? { bz_status: 'error', bz_error: `${failed} file${failed === 1 ? '' : 's'} couldn’t be copied to BizDock Drive.` } : { bz_status: 'done', bz_error: null, bz_at: new Date().toISOString() })
    .eq('id', recId)
}

/** BizDock's own copy of a file vs. what Drive has: the same checksum (or, for a file our storage kept in parts, the same
 *  size and the same first and last 4 MB) → checked */
async function bzVerify(admin: SupabaseClient, run: BzRun, f: Row, driveId: string, driveMd5: string | null, driveSize: number) {
  if (!f.local_path) return
  const slash = String(f.local_path).indexOf('/')
  const bucket = String(f.local_path).slice(0, slash)
  const path = String(f.local_path).slice(slash + 1)
  const url = `${SUPA_URL}/storage/v1/object/${bucket}/${path}`
  const head = await fetch(url, { method: 'HEAD', headers: { Authorization: `Bearer ${SERVICE_KEY}`, apikey: SERVICE_KEY } })
  if (!head.ok) {
    await admin.from('backup_files').update({ verify_note: `BizDock's copy not found (${head.status})` }).eq('id', f.id)
    return
  }
  const etag = String(head.headers.get('etag') ?? '').replace(/^W\//, '').replace(/"/g, '').toLowerCase()
  const size = Number(head.headers.get('content-length')) || 0
  let ok = false
  let note = ''
  if (/^[0-9a-f]{32}$/.test(etag) && driveMd5) {
    ok = etag === driveMd5.toLowerCase()
    note = ok ? 'checksum matches' : `checksum differs (BizDock ${etag}, Drive ${driveMd5})`
  } else if (size && size === driveSize) {
    // stored in parts: no plain checksum → the first and the last 4 MB must be the same bytes
    const piece = 4 * 1024 * 1024
    const ranges = size <= piece * 2 ? [`bytes=0-${size - 1}`] : [`bytes=0-${piece - 1}`, `bytes=${size - piece}-${size - 1}`]
    const sha = async (res: Response) => new Uint8Array(await crypto.subtle.digest('SHA-256', await res.arrayBuffer())).join(',')
    ok = true
    for (const range of ranges) {
      const [a, b] = await Promise.all([
        fetch(url, { headers: { Range: range, Authorization: `Bearer ${SERVICE_KEY}`, apikey: SERVICE_KEY } }),
        fetch(`https://www.googleapis.com/drive/v3/files/${driveId}?alt=media`, { headers: { Range: range, Authorization: `Bearer ${run.token}` } }),
      ])
      if (!a.ok || !b.ok || (await sha(a)) !== (await sha(b))) {
        ok = false
        break
      }
    }
    note = ok ? 'size and first / last 4 MB match' : 'the bytes differ'
  } else note = `size differs (BizDock ${size}, Drive ${driveSize})`
  await admin.from('backup_files').update({ verified_at: ok ? new Date().toISOString() : null, verify_note: note }).eq('id', f.id)
}

/** one file → BizDock Drive: a resumable upload streamed from Zoom / BizDock's storage / the call's link */
async function bzCopy(admin: SupabaseClient, run: BzRun, fileId: string, deadline: number) {
  const { data: f } = await admin.from('backup_files').select('*').eq('id', fileId).maybeSingle()
  if (!f || !['waiting', 'copying'].includes(f.status)) return
  const now = () => new Date().toISOString()
  const failed = async (msg: string) => {
    const tries = Number(f.tries) + 1
    await admin.from('backup_files').update({ tries, error: msg.slice(0, 300), status: tries >= 5 ? 'error' : f.status, updated_at: now() }).eq('id', f.id)
    if (tries >= 5 && f.source_table === 'meeting_recordings') await bzRecordingState(admin, f.source_id)
  }
  const finish = async (driveId: string) => {
    const meta = await drive(run.token, `/files/${driveId}?fields=id,md5Checksum,size`).catch(() => ({}))
    const size = Number(meta.size) || Number(f.size) || 0
    await admin
      .from('backup_files')
      .update({ status: 'done', drive_file_id: driveId, drive_md5: meta.md5Checksum ?? null, drive_size: size || null, bytes_done: size, upload_url: null, error: null, updated_at: now() })
      .eq('id', f.id)
    await bzVerify(admin, run, f, driveId, meta.md5Checksum ?? null, size).catch(async (e) => {
      await admin.from('backup_files').update({ verify_note: `couldn't check: ${(e as Error).message}`.slice(0, 300) }).eq('id', f.id)
    })
    if (f.source_table === 'meeting_recordings') await bzRecordingState(admin, f.source_id)
  }
  try {
    const folder = await bzFolder(admin, run, f.tenant_id, f.folder as string[])
    if (f.source_table === 'meeting_recordings') await admin.from('meeting_recordings').update({ bz_folder_id: folder }).eq('id', f.source_id).is('bz_folder_id', null)
    // copied before (the run stopped before it was noted): not again
    if (!f.upload_url) {
      const have = await drive(run.token, `/files?${new URLSearchParams({ q: `appProperties has { key='bz' and value='${f.id}' } and trashed=false`, fields: 'files(id)', pageSize: '1' })}`).catch(() => ({}))
      if (have?.files?.[0]?.id) return await finish(have.files[0].id)
    }
    const meta = { name: String(f.name), parents: [folder], ...(f.mime ? { mimeType: String(f.mime) } : {}), appProperties: { bz: String(f.id) } }
    const src = String(f.source_url)

    // BizDock's transcript / summary
    if (src.startsWith('text:')) {
      const { data: r } = await admin.from('meeting_recordings').select('transcript, summary').eq('id', f.source_id).maybeSingle()
      const text = String(src === 'text:summary' ? (r?.summary ?? '') : (r?.transcript ?? ''))
      const body = new TextEncoder().encode(text)
      const u = await uploadSession(run.token, { ...meta, mimeType: 'text/plain' }, body.length || null)
      const up = await fetch(u, { method: 'PUT', headers: { 'Content-Type': 'text/plain' }, body })
      const d = await up.json().catch(() => ({}))
      if (!up.ok || !d.id) throw new Error(d?.error?.message ?? `Google Drive error ${up.status}`)
      return await finish(d.id)
    }

    const fetchSource = async (from: number) => {
      const headers: Record<string, string> = from > 0 ? { Range: `bytes=${from}-` } : {}
      if (src.startsWith('bucket:')) {
        return await fetch(`${SUPA_URL}/storage/v1/object/${src.slice(7)}`, { headers: { ...headers, Authorization: `Bearer ${SERVICE_KEY}`, apikey: SERVICE_KEY } })
      }
      if (f.kind === 'zoom') {
        // a Zoom download link: with the meeting's Zoom account
        const { data: r } = await admin.from('meeting_recordings').select('zoom_account_id, meeting_id, event_id').eq('id', f.source_id).maybeSingle()
        const parent = r?.meeting_id
          ? (await admin.from('meetings').select('zoom_account_id').eq('id', r.meeting_id).maybeSingle()).data
          : (await admin.from('events').select('zoom_account_id').eq('id', String(r?.event_id ?? '')).maybeSingle()).data
        const a = await loadAccount(admin, r?.zoom_account_id ?? parent?.zoom_account_id)
        if (!a) throw new Error('its Zoom account was removed or switched off')
        return await fetch(`${src}${src.includes('?') ? '&' : '?'}access_token=${await tokenFor(a)}`, { headers })
      }
      return await fetch(src, { headers })
    }

    let size = Number(f.size) || 0
    let url = f.upload_url as string | null
    let from = 0
    if (url && size) {
      const st = await uploadStatus(url, size)
      if (st.id) return await finish(st.id)
      if (st.gone) url = null
      else from = st.offset
    }
    let res = await fetchSource(from)
    // Zoom says the file is gone: BizDock's own copy of it, when there is one
    if (!res.ok && f.kind === 'zoom' && f.local_path && (res.status === 404 || res.status === 401)) {
      await res.body?.cancel()
      await admin.from('backup_files').update({ source_url: `bucket:${f.local_path}`, upload_url: null, bytes_done: 0 }).eq('id', f.id)
      f.source_url = `bucket:${f.local_path}`
      return await bzCopy(admin, run, fileId, deadline)
    }
    if (!res.ok || !res.body) throw new Error(`download answered ${res.status}`)
    if (from > 0 && res.status !== 206) {
      await res.body.cancel()
      from = 0
      url = null
      res = await fetchSource(0)
      if (!res.ok || !res.body) throw new Error(`download answered ${res.status}`)
    }
    if (!size) size = Number(res.headers.get('content-length')) || 0
    if (!size || (from === 0 && size < 8 * 1024 * 1024)) {
      // small (or unknown size): read whole, one upload with its real length
      const buf = new Uint8Array(await res.arrayBuffer())
      const u = await uploadSession(run.token, meta, buf.length || null)
      const up = await fetch(u, { method: 'PUT', body: buf })
      const d = await up.json().catch(() => ({}))
      if (!up.ok || !d.id) throw new Error(d?.error?.message ?? `Google Drive error ${up.status}`)
      await admin.from('backup_files').update({ size: buf.length }).eq('id', f.id)
      return await finish(d.id)
    }
    if (!url) {
      url = await uploadSession(run.token, meta, size)
      from = 0
    }
    await admin.from('backup_files').update({ status: 'copying', upload_url: url, size, bytes_done: from, updated_at: now() }).eq('id', f.id)
    const stop = new AbortController()
    const timer = setTimeout(() => stop.abort(), Math.max(10_000, deadline - Date.now() - 20_000))
    try {
      const up = await fetch(url, {
        method: 'PUT',
        headers: { 'Content-Length': String(size - from), 'Content-Range': `bytes ${from}-${size - 1}/${size}`, ...(f.mime ? { 'Content-Type': String(f.mime) } : {}) },
        body: res.body,
        signal: stop.signal,
        duplex: 'half',
      } as RequestInit)
      const d = await up.json().catch(() => ({}))
      if (!up.ok || !d.id) throw new Error(d?.error?.message ?? `Google Drive answered ${up.status}`)
      return await finish(d.id)
    } catch (e) {
      if (stop.signal.aborted) {
        // out of time: the next run carries on from what Google has
        const st = await uploadStatus(url, size)
        await admin.from('backup_files').update({ bytes_done: st.offset, updated_at: now() }).eq('id', f.id)
        return
      }
      throw e
    } finally {
      clearTimeout(timer)
    }
  } catch (e) {
    await failed((e as Error).message)
  }
}

/** folders made twice (several copy runs made the same folder at once) → one per name: the twin's contents moved into
 *  the kept folder (the one BizDock uses, else the oldest), then the empty twin to Drive's trash. Only inside BizDock
 *  Drive's folder; safe to run again (stops before the time runs out, carries on next time). */
async function bzDedupe(admin: SupabaseClient, run: BzRun, deadline: number) {
  const known = new Set<string>()
  const { data: f1 } = await admin.from('drive_folders').select('folder_id').like('path', 'bizdock:%')
  for (const x of (f1 ?? []) as { folder_id: string }[]) known.add(x.folder_id)
  const { data: t1 } = await admin.from('platform_drive_tenants').select('folder_id')
  for (const x of (t1 ?? []) as { folder_id: string }[]) known.add(x.folder_id)
  const remap = new Map<string, string>()
  let moved = 0
  let trashed = 0
  let finished = true
  const listAll = async (parent: string, foldersOnly: boolean) => {
    const out: { id: string; name: string; createdTime: string }[] = []
    let next = ''
    do {
      const d = await drive(
        run.token,
        `/files?${new URLSearchParams({
          q: `'${parent}' in parents and trashed=false${foldersOnly ? " and mimeType='application/vnd.google-apps.folder'" : ''}`,
          fields: 'nextPageToken, files(id,name,createdTime)',
          pageSize: '1000',
          ...(next ? { pageToken: next } : {}),
        })}`,
      )
      out.push(...((d.files ?? []) as { id: string; name: string; createdTime: string }[]))
      next = String(d.nextPageToken ?? '')
    } while (next)
    return out
  }
  const visit = async (parent: string): Promise<void> => {
    if (Date.now() > deadline) {
      finished = false
      return
    }
    const groups = new Map<string, { id: string; name: string; createdTime: string }[]>()
    for (const k of await listAll(parent, true)) {
      const key = k.name.trim().toLowerCase()
      groups.set(key, [...(groups.get(key) ?? []), k])
    }
    const keep: string[] = []
    for (const g of groups.values()) {
      g.sort((a, b) => Number(known.has(b.id)) - Number(known.has(a.id)) || String(a.createdTime).localeCompare(String(b.createdTime)))
      const canon = g[0]
      keep.push(canon.id)
      for (const dup of g.slice(1)) {
        const inside = await listAll(dup.id, false)
        for (let i = 0; i < inside.length; i += 8) {
          if (Date.now() > deadline) {
            finished = false
            return
          }
          await Promise.all(
            inside.slice(i, i + 8).map((x) =>
              drive(run.token, `/files/${x.id}?${new URLSearchParams({ addParents: canon.id, removeParents: dup.id, fields: 'id' })}`, { method: 'PATCH', body: '{}' }).then(() => moved++),
            ),
          )
        }
        remap.set(dup.id, canon.id)
        // BizDock goes on with the kept folder (saved right away: a run can be cut off)
        await admin.from('drive_folders').update({ folder_id: canon.id }).eq('folder_id', dup.id)
        await admin.from('meeting_recordings').update({ bz_folder_id: canon.id }).eq('bz_folder_id', dup.id)
        await admin.from('platform_drive_tenants').update({ folder_id: canon.id }).eq('folder_id', dup.id)
        if (!(await listAll(dup.id, false)).length) {
          await drive(run.token, `/files/${dup.id}?fields=id`, { method: 'PATCH', body: JSON.stringify({ trashed: true }) })
          trashed++
        }
      }
    }
    for (const id of keep) await visit(id)
  }
  await visit(run.root)
  return { merged: remap.size, moved, trashed, finished }
}

// ---------------- playing recordings: BizDock Drive (else Zoom while it's being copied, else BizDock's storage) ----------------
/** a workspace flag (tenants.extra_pages), read once per run */
const flagCache = new Map<string, string[]>()
async function tenantHas(admin: SupabaseClient, tenantId: string, flag: string) {
  if (!flagCache.has(tenantId)) {
    const { data } = await admin.from('tenants').select('extra_pages').eq('id', tenantId).maybeSingle()
    flagCache.set(tenantId, ((data?.extra_pages ?? []) as string[]).map(String))
  }
  return flagCache.get(tenantId)!.includes(flag)
}
/** the Zoom account a recording came from */
async function recAccount(admin: SupabaseClient, r: Row) {
  const parent = r.meeting_id
    ? (await admin.from('meetings').select('zoom_account_id').eq('id', r.meeting_id).maybeSingle()).data
    : r.event_id
      ? (await admin.from('events').select('zoom_account_id').eq('id', r.event_id).maybeSingle()).data
      : null
  return await loadAccount(admin, r.zoom_account_id ?? parent?.zoom_account_id)
}
/** BizDock's pick of a recording's Zoom files: the video (by view) and the audio */
function recPicks(r: Row) {
  const zf = ((r.zoom_files ?? []) as Row[]).filter((f) => f.id)
  const mp4 = zf.filter((f) => f.file_type === 'MP4')
  return { video: VIDEO_PREF.map((t) => mp4.find((f) => f.recording_type === t)).find(Boolean) ?? mp4[0] ?? null, audio: zf.find((f) => f.file_type === 'M4A') ?? null }
}
/** that file's copy in BizDock Drive (copied and done) */
async function driveFileFor(admin: SupabaseClient, recId: string, zoomFileId: string | null, kind: 'video' | 'audio') {
  const { data } = await admin
    .from('backup_files')
    .select('source_key, local_kind, drive_file_id, drive_size, size')
    .eq('source_table', 'meeting_recordings')
    .eq('source_id', recId)
    .eq('status', 'done')
    .not('drive_file_id', 'is', null)
  const rows = (data ?? []) as Row[]
  const f = (zoomFileId ? rows.find((x) => String(x.source_key) === zoomFileId) : null) ?? rows.find((x) => x.local_kind === kind)
  return f ? { id: String(f.drive_file_id), size: Number(f.drive_size ?? f.size) || 0 } : null
}
const driveMediaUrl = (id: string) => `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}?alt=media&supportsAllDrives=true`
const withAccess = (u: unknown, t: string) => `${u}${String(u).includes('?') ? '&' : '?'}access_token=${t}`

/** the recording's audio (else video) when BizDock kept no copy: Zoom while it has it, else BizDock Drive (for the AI) */
async function remoteMedia(admin: SupabaseClient, r: Row): Promise<{ src: MediaSrc; size: number; mime: string } | null> {
  if (r.source !== 'zoom') return null
  const { video, audio } = recPicks(r)
  const pick = audio ?? video
  if (!pick) return null
  const isAudio = pick === audio
  const mime = isAudio ? 'audio/mp4' : 'video/mp4'
  const name = `${r.id}.${isAudio ? 'm4a' : 'mp4'}`
  if (!r.zoom_deleted_at && pick.download_url) {
    const a = await recAccount(admin, r)
    if (a) return { src: { url: withAccess(pick.download_url, await tokenFor(a)), name }, size: Number(pick.file_size) || 0, mime }
  }
  const d = await driveFileFor(admin, String(r.id), String(pick.id), isAudio ? 'audio' : 'video')
  if (d) return { src: { url: driveMediaUrl(d.id), headers: { Authorization: `Bearer ${await platformDriveToken(admin)}` }, name }, size: d.size, mime }
  return null
}

type PlaySrc = { kind: 'drive'; id: string } | { kind: 'zoom'; url: string } | { kind: 'storage'; path: string }
/** where a recording's video / audio plays from: BizDock Drive, else Zoom (being copied), else BizDock's storage */
async function playSource(admin: SupabaseClient, r: Row, k: 'video' | 'audio'): Promise<PlaySrc | null> {
  const local = (k === 'video' ? r.video_path : r.audio_path) as string | null
  if (r.source === 'zoom') {
    const pick = recPicks(r)[k]
    const d = await driveFileFor(admin, String(r.id), pick ? String(pick.id) : null, k)
    if (d) return { kind: 'drive', id: d.id }
    if (pick?.download_url && !r.zoom_deleted_at) return { kind: 'zoom', url: String(pick.download_url) }
  }
  return local ? { kind: 'storage', path: local } : null
}

const PLAY_CHUNK = 8 * 1024 * 1024
const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const unb64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4)), (c) => c.charCodeAt(0))
type PlayTok = { r: string; k: 'video' | 'audio'; e: number; d: 0 | 1 }
async function playSig(body: string) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(`rec-play:${SERVICE_KEY}`), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return b64u(new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body))))
}
async function playToken(t: PlayTok) {
  const body = b64u(new TextEncoder().encode(JSON.stringify(t)))
  return `${body}.${await playSig(body)}`
}
async function readPlayToken(tok: string): Promise<PlayTok | null> {
  const [body, sig] = tok.split('.')
  if (!body || !sig) return null
  const want = await playSig(body)
  if (want.length !== sig.length) return null
  let diff = 0
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ sig.charCodeAt(i)
  if (diff) return null
  try {
    const t = JSON.parse(new TextDecoder().decode(unb64u(body))) as PlayTok
    return t.e * 1000 > Date.now() && (t.k === 'video' || t.k === 'audio') ? t : null
  } catch {
    return null
  }
}

/** a recording's player links (ttl seconds): 'rec-drive-player' workspaces stream from BizDock Drive (else Zoom while it's
 *  being copied), others play BizDock's storage copy as before. Video if there is one, else the audio. */
async function playUrls(admin: SupabaseClient, r: Row, ttl: number): Promise<{ video_url: string | null; audio_url: string | null; download_url: string | null; from: string | null }> {
  const signed = async (path: string, download = false) =>
    (await admin.storage.from(REC_BUCKET).createSignedUrl(path, ttl, download ? { download: true } : undefined)).data?.signedUrl ?? null
  if (!(await tenantHas(admin, String(r.tenant_id), 'rec-drive-player'))) {
    const path = (r.video_path ?? r.audio_path) as string | null
    return {
      video_url: r.video_path ? await signed(String(r.video_path)) : null,
      audio_url: !r.video_path && r.audio_path ? await signed(String(r.audio_path)) : null,
      download_url: path ? await signed(path, true) : null,
      from: path ? 'storage' : null,
    }
  }
  let k: 'video' | 'audio' = 'video'
  let src = await playSource(admin, r, 'video')
  if (!src) {
    k = 'audio'
    src = await playSource(admin, r, 'audio')
  }
  if (!src) return { video_url: null, audio_url: null, download_url: null, from: null }
  const e = Math.floor(Date.now() / 1000) + ttl
  const link = async (d: 0 | 1) =>
    src!.kind === 'storage' ? await signed(src!.path, d === 1) : `${SUPA_URL}/functions/v1/zoom?play=${await playToken({ r: String(r.id), k, e, d })}`
  const play = await link(0)
  return { video_url: k === 'video' ? play : null, audio_url: k === 'audio' ? play : null, download_url: await link(1), from: src.kind }
}

/** GET ?play=<token>: the recording's bytes for the player (Range: at most 8 MB a request, so each call stays short) */
async function playStream(req: Request, admin: SupabaseClient) {
  const h = new Headers({ 'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': 'Content-Range, Content-Length, Accept-Ranges', 'Cache-Control': 'private, no-store' })
  const text = (msg: string, status: number) => new Response(msg, { status, headers: { ...Object.fromEntries(h), 'Content-Type': 'text/plain; charset=utf-8' } })
  const t = await readPlayToken(new URL(req.url).searchParams.get('play') ?? '')
  if (!t) return text('This link has expired — please reload the page.', 403)
  const { data: r } = await admin.from('meeting_recordings').select('*').eq('id', t.r).maybeSingle()
  if (!r) return text('Recording not found.', 404)
  const src = await playSource(admin, r, t.k)
  if (!src) return text('The recording is being saved — please check again a little later.', 404)
  if (src.kind === 'storage') {
    const { data } = await admin.storage.from(REC_BUCKET).createSignedUrl(src.path, 3600, t.d ? { download: true } : undefined)
    if (!data?.signedUrl) return text('Recording not found.', 404)
    return new Response(null, { status: 302, headers: { ...Object.fromEntries(h), Location: data.signedUrl } })
  }
  // the range asked for (an open-ended or bigger one is cut to 8 MB; the player asks for the rest)
  let range: string | null = null
  const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.get('range') ?? '')
  if (m) {
    const start = Number(m[1])
    const end = m[2] ? Math.min(Number(m[2]), start + PLAY_CHUNK - 1) : start + PLAY_CHUNK - 1
    range = `bytes=${start}-${end}`
  }
  let up: Response
  try {
    if (src.kind === 'drive') {
      up = await fetch(driveMediaUrl(src.id), { headers: { Authorization: `Bearer ${await platformDriveToken(admin)}`, ...(range ? { Range: range } : {}) } })
    } else {
      const a = await recAccount(admin, r)
      if (!a) return text('The recording is being saved — please check again a little later.', 404)
      up = await fetch(withAccess(src.url, await tokenFor(a)), { headers: range ? { Range: range } : {} })
    }
  } catch (e) {
    return text(`Couldn’t read the recording: ${(e as Error).message}`, 502)
  }
  if (up.status === 416) return new Response(null, { status: 416, headers: h })
  if (!up.ok || !up.body) {
    await up.body?.cancel()
    return text(`Couldn’t read the recording (${up.status}).`, 502)
  }
  for (const k of ['content-length', 'content-range']) {
    const v = up.headers.get(k)
    if (v) h.set(k, v)
  }
  const ct = up.headers.get('content-type') ?? ''
  h.set('Content-Type', ct && !/octet-stream|text\//.test(ct) ? ct : t.k === 'video' ? 'video/mp4' : 'audio/mp4')
  h.set('Accept-Ranges', 'bytes')
  const name = `${String(r.title ?? 'Recording').replace(/[^\w .()-]+/g, ' ').trim().slice(0, 80) || 'Recording'}.${t.k === 'video' ? 'mp4' : 'm4a'}`
  h.set('Content-Disposition', `${t.d ? 'attachment' : 'inline'}; filename="${name}"`)
  if (req.method === 'HEAD') {
    await up.body.cancel()
    return new Response(null, { status: up.status, headers: h })
  }
  return new Response(up.body, { status: up.status, headers: h })
}

/** Remove BizDock's copy (admin setting): files checked in BizDock Drive → BizDock's storage copy goes */
async function bzCleanup(admin: SupabaseClient, deadline: number) {
  const { data: list } = await admin.rpc('bz_cleanup_candidates', { p_limit: 50 })
  let removed = 0
  for (const c of (list ?? []) as { id: string; local_path: string; local_kind: string; recording_id: string }[]) {
    if (Date.now() > deadline) break
    const slash = c.local_path.indexOf('/')
    const bucket = c.local_path.slice(0, slash)
    const path = c.local_path.slice(slash + 1)
    // only BizDock's recordings bucket, and only the copy the recording still points to
    if (bucket !== REC_BUCKET) continue
    const col = c.local_kind === 'video' ? 'video_path' : 'audio_path'
    const { data: r } = await admin.from('meeting_recordings').select(`id, ${col}`).eq('id', c.recording_id).maybeSingle()
    if (!r || (r as Row)[col] !== path) {
      await admin.from('backup_files').update({ cleaned_at: new Date().toISOString(), verify_note: 'BizDock’s copy was already gone' }).eq('id', c.id)
      continue
    }
    const { error } = await admin.storage.from(bucket).remove([path])
    if (error) continue
    await admin.from('meeting_recordings').update({ [col]: null }).eq('id', c.recording_id)
    await admin.from('backup_files').update({ cleaned_at: new Date().toISOString() }).eq('id', c.id)
    removed++
  }
  return removed
}

/**
 * Meetings made straight in Zoom → the calendar (zoom_meeting_upsert): one meeting, with its host's email and every
 * date of a recurring one (Zoom's "get a meeting").
 */
async function upsertZoomMeeting(admin: SupabaseClient, acc: Account, zoomId: string, member?: string) {
  const m = await zoom(acc, 'GET', `/meetings/${encodeURIComponent(zoomId)}?show_previous_occurrences=false`)
  // a webinar or an instant meeting that's over: nothing to add
  if (!m?.id) return { skipped: 'not found' }
  const { data, error } = await admin.rpc('zoom_meeting_upsert', { p_integration: acc.id, p_m: { ...m, id: String(m.id) }, p_deleted: false, ...(member ? { p_member: member } : {}) })
  if (error) throw new Error(error.message)
  return data
}

/** every 15 minutes: an account's coming meetings in the calendar; coming synced ones no longer on Zoom are cancelled */
async function meetingsSync(admin: SupabaseClient, acc: Account) {
  const ids = new Set<string>()
  let next = ''
  try {
    do {
      const page = await zoom(acc, 'GET', `/users/${hostOf(acc)}/meetings?${new URLSearchParams({ type: 'upcoming', page_size: '300', ...(next ? { next_page_token: next } : {}) })}`)
      for (const m of ((page.meetings as Row[]) ?? [])) ids.add(String(m.id))
      next = String(page.next_page_token ?? '')
    } while (next)
  } catch (e) {
    // no list scope yet: nothing to do (the webhook still brings new ones)
    return { skipped: (e as Error).message }
  }
  let added = 0
  let updated = 0
  let cancelled = 0
  for (const id of ids) {
    try {
      const r = (await upsertZoomMeeting(admin, acc, id)) as { added?: number; updated?: number; cancelled?: number } | null
      added += Number(r?.added ?? 0)
      updated += Number(r?.updated ?? 0)
      cancelled += Number(r?.cancelled ?? 0)
    } catch (e) {
      console.log('zoom meetings_sync', id, (e as Error).message)
    }
  }
  // synced ones still coming in BizDock but gone from Zoom: deleted there
  const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10)
  const { data: mine } = await admin.from('meetings').select('zoom_meeting_id').eq('zoom_account_id', acc.id).eq('zoom_sync', true).eq('status', 'scheduled').gte('meeting_date', today)
  for (const z of new Set(((mine ?? []) as { zoom_meeting_id: string }[]).map((x) => x.zoom_meeting_id))) {
    if (ids.has(z)) continue
    const { data } = await admin.rpc('zoom_meeting_upsert', { p_integration: acc.id, p_m: { id: z }, p_deleted: true })
    cancelled += Number((data as { cancelled?: number } | null)?.cancelled ?? 0)
  }
  return { meetings: ids.size, added, updated, cancelled }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  const isPlay = (req.method === 'GET' || req.method === 'HEAD') && new URL(req.url).searchParams.has('play')
  if (req.method !== 'POST' && !isPlay) return fail('Use POST', 405)
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })
  // the player's stream (a signed link from rec_play / watch)
  if (isPlay) return await playStream(req, admin)
  let b: Row
  try {
    b = await req.json()
  } catch {
    return fail('Bad request')
  }
  const action = String(b.action ?? '')

  // ---- from the database / workflow runner ----
  const cronHeader = req.headers.get('x-cron-secret')
  if (cronHeader) {
    const { data: secret } = await admin.rpc('workflow_cron_secret')
    if (!secret || cronHeader !== secret) return fail('Not allowed', 401)
    if (action === 'sync') return json(b.kind === 'event' ? await syncEvent(admin, String(b.id)) : await syncMeeting(admin, String(b.id)))
    if (action === 'delete') return json(await removeZoom(admin, b))
    // meetings made straight in Zoom: every 15 minutes per account, and Zoom's webhook (meeting.created / updated / deleted)
    if (action === 'meetings_sync') {
      const acc = await loadAccount(admin, b.id)
      if (!acc) return json({ skipped: 'account off' })
      return json(await meetingsSync(admin, acc))
    }
    if (action === 'meeting_event') {
      const zoomAccount = String(b.account_id ?? '')
      const obj = (b.object ?? {}) as Row
      const zid = String(obj.id ?? '')
      if (!zid) return json({ skipped: 'no meeting' })
      // a meeting BizDock itself just made in Zoom: give BizDock a moment to save its Zoom ID first (no double)
      if (b.event === 'meeting.created') await new Promise((r) => setTimeout(r, 15_000))
      // every BizDock Zoom connection of this Zoom account (usually one)
      const { data: rows } = await admin.from('integrations').select('*').eq('provider', 'zoom').eq('is_enabled', true)
        .or(`config->>account_id.eq.${zoomAccount},config->>zoom_account_id.eq.${zoomAccount}`)
      const out = []
      for (const r of (rows ?? []) as Row[]) {
        const acc = toAccount(r)
        try {
          if (b.event === 'meeting.deleted') {
            const occ = ((obj.occurrences as Row[] | undefined) ?? [])[0]?.occurrence_id
            const { data } = await admin.rpc('zoom_meeting_upsert', { p_integration: acc.id, p_m: { id: zid, ...(occ ? { occurrence_id: String(occ) } : {}) }, p_deleted: true })
            out.push(data)
          } else out.push(await upsertZoomMeeting(admin, acc, zid))
        } catch (e) {
          out.push({ error: (e as Error).message })
        }
      }
      return json({ ok: true, accounts: out })
    }
    // Batches → TagMango: a link TagMango can download the recording's video from (7 days): BizDock storage when it's
    // there, else a signed BizDock link that streams it from BizDock Drive / Zoom
    if (action === 'tm_link') {
      const { data: rec } = await admin.from('meeting_recordings').select('*').eq('id', String(b.id ?? '')).maybeSingle()
      if (!rec) return json({ url: null, error: 'Recording not found.' })
      const src = await playSource(admin, rec, 'video')
      if (!src) return json({ url: null, error: 'No video in this recording yet.' })
      const ttl = 7 * 86400
      if (src.kind === 'storage') {
        const { data } = await admin.storage.from(REC_BUCKET).createSignedUrl(src.path, ttl)
        return json({ url: data?.signedUrl ?? null })
      }
      const tok = await playToken({ r: String(rec.id), k: 'video', e: Math.floor(Date.now() / 1000) + ttl, d: 1 })
      return json({ url: `${SUPA_URL}/functions/v1/zoom?play=${tok}` })
    }
    if (action === 'cron') {
      const { data: due } = await admin.rpc('zoom_due', { p_limit: 10 })
      const done = []
      for (const d of (due ?? []) as { kind: 'meeting' | 'event'; id: string }[]) {
        try {
          done.push({ ...d, ...(await pull(admin, d.kind, d.id)) })
        } catch (e) {
          await admin.from(d.kind === 'meeting' ? 'meetings' : 'events').update({ zoom_error: (e as Error).message, zoom_pull_count: 2 }).eq('id', d.id)
          done.push({ ...d, error: (e as Error).message })
        }
      }
      return json({ done })
    }
    if (action === 'rec_find') {
      const { data: due } = await admin.rpc('recording_due', { p_limit: 10 })
      const done = []
      for (const d of (due ?? []) as { kind: 'meeting' | 'event'; id: string }[]) {
        try {
          done.push({ ...d, ...(await findRecording(admin, d.kind, d.id)) })
        } catch (e) {
          done.push({ ...d, error: (e as Error).message })
        }
      }
      return json({ done })
    }
    if (action === 'day1_copy') {
      // "Who joins each date?" = Day 1's people (+ new registrations): registrants onto the later dates (up to ~25 s a call)
      const deadline = Date.now() + 25_000
      const { data: due } = await admin.rpc('webinar_day1_due', { p_limit: 30 })
      const done = []
      for (const d of (due ?? []) as { reg_id: string; tenant_id: string; webinar_id: string; lead_id: string; event_ids: string[] }[]) {
        if (Date.now() > deadline) break
        // claimed: two runs at once (a registration's start + the every-minute job) never register the same person twice
        // (Zoom allows 3 a day per person per meeting)
        const { data: claimed } = await admin
          .from('webinar_registrations')
          .update({ copy_tried_at: new Date().toISOString(), copy_error: null })
          .eq('id', d.reg_id)
          .or(`copy_tried_at.is.null,copy_tried_at.lt.${new Date(Date.now() - 20 * 3600_000).toISOString()}`)
          .select('id')
        if (!claimed?.length) continue
        try {
          done.push({ reg: d.reg_id, ...(await copyDay1(admin, d)) })
        } catch (e) {
          const m = (e as Error).message.slice(0, 300)
          await admin.from('webinar_registrations').update({ copy_error: m }).eq('id', d.reg_id)
          done.push({ reg: d.reg_id, error: m })
        }
      }
      return json({ done })
    }
    if (action === 'rec_titles') {
      // imported recordings' meetings still named after Zoom's topic → "<client> - <purpose>" (up to 15 a call)
      const { data: recs } = await admin
        .from('meeting_recordings')
        .select('id, tenant_id, title, meeting:meetings!inner(title, zoom_import)')
        .eq('meetings.zoom_import', true)
        .eq('ai_status', 'done')
        .not('summary', 'is', null)
        .limit(200)
      const todo = ((recs ?? []) as unknown as { id: string; tenant_id: string; title: string; meeting: { title: string } }[]).filter((x) => String(x.meeting?.title ?? '').trim() === String(x.title ?? '').trim()).slice(0, 15)
      const done = []
      for (const x of todo) {
        const g = await geminiFor(admin, x.tenant_id)
        if ('error' in g) {
          done.push({ id: x.id, error: g.error })
          continue
        }
        try {
          done.push({ id: x.id, ...(await titleImported(admin, g, x.id)) })
        } catch (e) {
          done.push({ id: x.id, error: (e as Error).message })
        }
      }
      return json({ done })
    }
    if (action === 'rec_work') {
      // up to ~4.5 minutes: claim a recording, work on it, let it go, next
      const deadline = Date.now() + 270_000
      let n = 0
      while (Date.now() < deadline - 60_000) {
        const { data: id } = await admin.rpc('recording_claim')
        if (!id) break
        try {
          await workRecording(admin, String(id), deadline)
        } finally {
          await admin.from('meeting_recordings').update({ lease_until: null }).eq('id', String(id))
        }
        n++
      }
      return json({ worked: n })
    }
    if (action === 'bz_dedupe') {
      // BizDock Drive: merge folders made twice (see bzDedupe)
      const { data: pd } = await admin.from('platform_drive').select('status, root_folder_id').eq('id', 1).maybeSingle()
      if (!pd || pd.status !== 'connected' || !pd.root_folder_id) return json({ skipped: 'BizDock Drive not connected' })
      const run: BzRun = { token: await platformDriveToken(admin), root: String(pd.root_folder_id), folders: new Map(), tenants: new Map() }
      // under 2 minutes, so the answer comes back (the gateway gives up after 150 s); run it again until finished
      return json(await bzDedupe(admin, run, Date.now() + 110_000))
    }
    if (action === 'bz_work') {
      // BizDock Drive: list new recordings' files, copy (3 at a time, new before old), then Remove BizDock's copy
      const deadline = Date.now() + 270_000
      const { data: pd } = await admin.from('platform_drive').select('status, root_folder_id, migrate_old, connected_at').eq('id', 1).maybeSingle()
      if (!pd || pd.status !== 'connected' || !pd.root_folder_id) return json({ skipped: 'BizDock Drive not connected' })
      let token: string
      try {
        token = await platformDriveToken(admin)
      } catch (e) {
        return fail((e as Error).message)
      }
      const run: BzRun = { token, root: String(pd.root_folder_id), folders: new Map(), tenants: new Map() }
      const { data: todo } = await admin.rpc('bz_list_candidates', { p_limit: 10 })
      let listed = 0
      for (const t of (todo ?? []) as { recording_id: string }[]) {
        if (Date.now() > deadline - 200_000) break
        await bzList(admin, t.recording_id, !!pd.migrate_old, pd.connected_at ?? null)
        listed++
      }
      let copied = 0
      const worker = async () => {
        while (Date.now() < deadline - 60_000) {
          const { data: id } = await admin.rpc('bz_claim')
          if (!id) break
          try {
            await bzCopy(admin, run, String(id), deadline)
          } finally {
            await admin.from('backup_files').update({ lease_until: null }).eq('id', String(id))
          }
          copied++
        }
      }
      await Promise.all([worker(), worker(), worker()])
      const removed = await bzCleanup(admin, deadline)
      return json({ listed, copied, removed })
    }
    if (action === 'drive') {
      // recordings → the client's Google Drive: look at new ones, then upload files for up to ~4.5 minutes
      const deadline = Date.now() + 270_000
      const { data: todo } = await admin.rpc('drive_candidates', { p_limit: 5 })
      for (const c of (todo ?? []) as { recording_id: string; tenant_id: string; zoom_account_id: string; drive_integration_id: string }[]) await driveFind(admin, c)
      let n = 0
      while (Date.now() < deadline - 60_000) {
        const { data: id } = await admin.rpc('drive_claim')
        if (!id) break
        try {
          await driveCopy(admin, String(id), deadline)
        } finally {
          await admin.from('drive_copy_files').update({ lease_until: null }).eq('id', String(id))
        }
        n++
      }
      // "Delete from Zoom after it is in Drive": every file of the recording is in Drive → the Zoom cloud recording to Zoom's trash
      let deleted = 0
      const { data: del } = await admin.rpc('zoom_delete_candidates', { p_limit: 10 })
      for (const d of (del ?? []) as { recording_id: string; zoom_account_id: string; zoom_uuid: string }[]) {
        if (Date.now() > deadline) break
        const a = await loadAccount(admin, d.zoom_account_id)
        if (!a) continue
        try {
          await zoom(a, 'DELETE', `/meetings/${uuidPath(d.zoom_uuid)}/recordings?action=trash`)
          await admin.from('meeting_recordings').update({ zoom_deleted_at: new Date().toISOString(), zoom_delete_error: null }).eq('id', d.recording_id)
          deleted++
        } catch (e) {
          // already gone from Zoom: nothing left to delete
          if (e instanceof ZoomError && (e.status === 404 || e.code === 3301)) {
            await admin.from('meeting_recordings').update({ zoom_deleted_at: new Date().toISOString(), zoom_delete_error: 'Already gone from Zoom' }).eq('id', d.recording_id)
            continue
          }
          const { data: cur } = await admin.from('meeting_recordings').select('zoom_delete_tries').eq('id', d.recording_id).maybeSingle()
          await admin
            .from('meeting_recordings')
            .update({ zoom_delete_tries: Number(cur?.zoom_delete_tries ?? 0) + 1, zoom_delete_error: (e as Error).message.slice(0, 300) })
            .eq('id', d.recording_id)
        }
      }
      return json({ found: (todo ?? []).length, worked: n, deleted })
    }
    if (action === 'book_meeting') {
      const { data: m } = await admin.from('meetings').select('*, lead:leads(first_name, last_name)').eq('id', String(b.meeting_id)).maybeSingle()
      if (!m) return fail('Meeting not found.')
      let acc: Account | null = await loadAccount(admin, b.account)
      if (!acc) acc = await defaultAccount(admin, m.tenant_id)
      if (!acc || acc.tenant_id !== m.tenant_id) return fail('No Zoom account switched on. Add one in System Connections.')
      const who = [m.lead?.first_name, m.lead?.last_name].filter(Boolean).join(' ') || 'guest'
      try {
        const z = await upsertZoom(acc, 'meeting', null, String(b.topic || `Meeting with ${who}`), m.meeting_date, m.start_time, m.end_time)
        await admin
          .from('meetings')
          .update({ zoom_account_id: acc.id, zoom_meeting_id: z.id, link: z.join_url, zoom_start_url: z.start_url, zoom_password: z.password, zoom_error: null })
          .eq('id', m.id)
        return json(z)
      } catch (e) {
        await admin.from('meetings').update({ zoom_account_id: acc.id, zoom_error: (e as Error).message }).eq('id', m.id)
        return fail((e as Error).message)
      }
    }
    if (action === 'register') {
      // Register for webinar: the lead on this date's Zoom webinar → their own join link
      const { data: ev } = await admin.from('events').select('*').eq('id', String(b.event_id ?? '')).maybeSingle()
      if (!ev) return fail('Webinar date not found.')
      if (!ev.zoom_webinar_id) return fail(ev.zoom_error ? `The Zoom webinar isn't made yet: ${ev.zoom_error}` : "The Zoom webinar isn't made yet.")
      const acc = await loadAccount(admin, ev.zoom_account_id)
      if (!acc) return fail('The webinar’s Zoom account was removed or switched off.')
      // no email → a placeholder from the phone (Zoom's own emails are off); no last name → "-"
      let email = String(b.email ?? '').trim().toLowerCase()
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) email = placeholderEmail(b.phone)
      if (!email) return fail('The lead has no email or phone: Zoom needs one to register them.')
      const body: Row = {
        email,
        first_name: String(b.first_name ?? '').trim().slice(0, 64) || 'Guest',
        last_name: String(b.last_name ?? '').trim().slice(0, 64) || '-',
        phone: String(b.phone ?? '').trim() || '-',
      }
      try {
        const occ = ev.zoom_occurrence_id ? `?occurrence_ids=${encodeURIComponent(String(ev.zoom_occurrence_id))}` : ''
        const r = await zoom(acc, 'POST', `/${ev.zoom_kind === 'webinar' ? 'webinars' : 'meetings'}/${ev.zoom_webinar_id}/registrants${occ}`, body)
        if (!r.join_url) return fail('Zoom gave no join link for the registration.')
        return json({ registrant_id: String(r.registrant_id ?? r.id ?? ''), join_url: String(r.join_url) })
      } catch (e) {
        return fail((e as Error).message)
      }
    }
    if (action === 'webinar_series') return json(await syncWebinarSeries(admin, String(b.webinar_id ?? ''), b.rule == null ? null : String(b.rule)))
    if (action === 'unregister') {
      // Leads → Webinars board: the lead moved to another session, so their registration here is cancelled
      const { data: ev } = await admin.from('events').select('*').eq('id', String(b.event_id ?? '')).maybeSingle()
      if (!ev || !ev.zoom_webinar_id) return json({ ok: true, skipped: 'no Zoom webinar' })
      const acc = await loadAccount(admin, ev.zoom_account_id)
      if (!acc) return fail('The webinar’s Zoom account was removed or switched off.')
      const id = String(b.registrant_id ?? '').trim()
      if (!id) return json({ ok: true, skipped: 'no registrant' })
      try {
        const occ = ev.zoom_occurrence_id ? `?occurrence_id=${encodeURIComponent(String(ev.zoom_occurrence_id))}` : ''
        await zoom(acc, 'PUT', `/${ev.zoom_kind === 'webinar' ? 'webinars' : 'meetings'}/${ev.zoom_webinar_id}/registrants/status${occ}`, { action: 'cancel', registrants: [{ id }] })
        return json({ ok: true })
      } catch (e) {
        return fail((e as Error).message)
      }
    }
    if (action === 'create_adhoc') {
      let acc: Account | null = await loadAccount(admin, b.account)
      if (!acc) acc = await defaultAccount(admin, String(b.tenant_id))
      if (!acc || acc.tenant_id !== b.tenant_id) return fail('No Zoom account switched on. Add one in System Connections.')
      const start = String(b.start ?? '') // "2026-11-02T16:00"
      const date = start.slice(0, 10)
      const time = start.slice(11, 16) || '11:00'
      const dur = Number(b.duration) || 60
      const endMin = Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5)) + dur
      const end = `${String(Math.floor(endMin / 60) % 24).padStart(2, '0')}:${String(endMin % 60).padStart(2, '0')}`
      try {
        return json(await upsertZoom(acc, 'meeting', null, String(b.topic ?? 'Meeting'), date, time, endMin < 24 * 60 ? end : null))
      } catch (e) {
        return fail((e as Error).message)
      }
    }
    return fail('Unknown action')
  }

  // ---- anyone with the link: <app>/join/<meeting-id> → the Zoom meeting (its registration form when it needs one) ----
  if (action === 'join') {
    const zid = String(b.zoom_id ?? '').replace(/\D/g, '')
    const tid = String(b.tenant_id ?? '')
    if (zid.length < 9 || !/^[0-9a-f-]{36}$/i.test(tid)) return fail('Meeting not found.', 404)
    const { data: rows } = await admin
      .from('meetings')
      .select('title, meeting_date, start_time, end_time, status, link, needs_registration, zoom_registration_url')
      .eq('tenant_id', tid)
      .eq('zoom_meeting_id', zid)
      .neq('status', 'cancelled')
      .order('meeting_date')
      .order('start_time')
    const list = (rows ?? []) as Row[]
    if (!list.length) return fail('This meeting is no longer on.', 404)
    // the session on now, else the next one, else the last one
    const now = Date.now()
    const at = (r: Row, t: string) => Date.parse(`${r.meeting_date}T${String(r[t]).slice(0, 5)}:00+05:30`)
    const pick = list.find((r) => at(r, 'end_time') >= now) ?? list[list.length - 1]
    const url = pick.needs_registration && pick.zoom_registration_url ? String(pick.zoom_registration_url) : String(pick.link ?? '')
    if (!url.startsWith('http')) return fail('The meeting link isn’t ready yet — please try again in a minute.', 404)
    return json({ url, title: pick.title ?? null, date: pick.meeting_date, start: String(pick.start_time).slice(0, 5), end: String(pick.end_time).slice(0, 5), ended: at(pick, 'end_time') < now })
  }

  // ---- anyone with the link: <app>/zoom/<meeting-id> ----
  if (action === 'watch') {
    // a share link made from Copy link (recording_share_links): its own expiry and what it shows
    const token = String(b.zoom_id ?? '')
    if (/^r[0-9a-f]{15}$/.test(token)) {
      const tid = String(b.tenant_id ?? '')
      const { data: link } = await admin.from('recording_share_links').select('*').eq('token', token).eq('tenant_id', tid).maybeSingle()
      if (!link) return fail('Recording not found.', 404)
      if (link.expires_at && new Date(link.expires_at).getTime() <= Date.now()) return fail('This link has expired.', 410)
      const { data: rec } = await admin
        .from('meeting_recordings')
        .select('*')
        .eq('id', link.recording_id)
        .maybeSingle()
      if (!rec) return fail('Recording not found.', 404)
      // Attendees, Q&A, Chat: the recording's own session (a meeting held twice = 2 sessions); names only, no emails
      const col = rec.meeting_id ? 'meeting_id' : 'event_id'
      const parent = rec.meeting_id ?? rec.event_id
      const session = <T extends { zoom_session?: string | null }>(rows: T[]) =>
        !rec.zoom_uuid || !rows.some((x) => x.zoom_session) ? rows : rows.filter((x) => x.zoom_session === rec.zoom_uuid)
      const attendees =
        link.show_attendees && parent
          ? session(((await admin.from('zoom_attendance').select('name, join_time, leave_time, minutes, zoom_session').eq(col, parent).order('join_time')).data ?? []) as Row[])
              .map((x) => ({ name: x.name ?? null, join_time: x.join_time ?? null, leave_time: x.leave_time ?? null, minutes: x.minutes ?? 0 }))
          : null
      const said =
        (link.show_qa || link.show_chat) && parent
          ? session(((await admin.from('zoom_comments').select('kind, name, body, answer, said_at, zoom_session').eq(col, parent).order('said_at')).data ?? []) as Row[])
          : []
      const talk = (k: string) => said.filter((x) => x.kind === k).map((x) => ({ name: x.name ?? null, body: x.body, answer: x.answer ?? null, said_at: x.said_at ?? null }))
      const left = link.expires_at ? Math.floor((new Date(link.expires_at).getTime() - Date.now()) / 1000) : 6 * 3600
      const ttl = Math.max(60, Math.min(6 * 3600, left))
      const media = link.show_video ? await playUrls(admin, rec, ttl) : null
      if (media && !media.video_url && !media.audio_url) return fail('The recording isn’t ready yet — please check again a little later.', 404)
      return json({
        title: rec.title,
        recorded_at: rec.recorded_at,
        duration_sec: rec.duration_sec,
        expires_at: link.expires_at,
        show: {
          video: link.show_video,
          attendees: !!link.show_attendees,
          zoom_transcript: !!link.show_zoom_transcript,
          transcript: link.show_transcript,
          summary: link.show_summary,
          qa: !!link.show_qa,
          chat: !!link.show_chat,
          notes: link.show_notes,
        },
        allow_download: !!link.allow_download,
        video_url: media?.video_url ?? null,
        audio_url: media?.audio_url ?? null,
        summary: link.show_summary ? rec.summary ?? null : null,
        notes: link.show_notes ? rec.notes ?? null : null,
        transcript: link.show_transcript ? rec.transcript ?? null : null,
        zoom_transcript: link.show_zoom_transcript ? rec.zoom_transcript ?? null : null,
        attendees,
        qa: link.show_qa ? talk('qa') : null,
        chat: link.show_chat ? talk('chat') : null,
      })
    }
    // <meeting-id>, or <meeting-id>-<yyyymmdd> for one session of a recurring meeting, or
    // <meeting-id>-<yyyymmdd>-<hhmm> for a meeting imported from a Zoom recording (auto-import / manual import)
    const [rawId, rawDay, rawTime] = String(b.zoom_id ?? '').split('-')
    const zid = rawId.replace(/\D/g, '')
    const day = /^\d{8}$/.test(rawDay ?? '') ? `${rawDay.slice(0, 4)}-${rawDay.slice(4, 6)}-${rawDay.slice(6)}` : null
    const hm = /^\d{4}$/.test(rawTime ?? '') ? `${rawTime.slice(0, 2)}:${rawTime.slice(2)}` : null
    const tid = String(b.tenant_id ?? '')
    if (zid.length < 9 || !/^[0-9a-f-]{36}$/i.test(tid)) return fail('Recording not found.', 404)
    const [{ data: m }, { data: ev }] = await Promise.all([
      (day && hm
        ? admin.from('meetings').select('id').eq('tenant_id', tid).eq('zoom_import', true).eq('agenda', `Zoom meeting ${zid}`).eq('meeting_date', day).gte('start_time', `${hm}:00`).lte('start_time', `${hm}:59`)
        : day
          ? admin.from('meetings').select('id').eq('tenant_id', tid).eq('zoom_meeting_id', zid).eq('meeting_date', day)
          : admin.from('meetings').select('id').eq('tenant_id', tid).eq('zoom_meeting_id', zid))
        .order('meeting_date', { ascending: false })
        .limit(1)
        .maybeSingle(),
      day && hm ? Promise.resolve({ data: null }) : admin.from('events').select('id').eq('tenant_id', tid).eq('zoom_webinar_id', zid).limit(1).maybeSingle(),
    ])
    if (!m && !ev) return fail('Recording not found.', 404)
    const { data: rec } = await admin
      .from('meeting_recordings')
      .select('*')
      .eq('tenant_id', tid)
      .eq(m ? 'meeting_id' : 'event_id', (m ?? ev)!.id)
      .eq('copy_status', 'done')
      .order('recorded_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    const media = rec ? await playUrls(admin, rec, 6 * 3600) : null
    if (!rec || !media || (!media.video_url && !media.audio_url)) return fail('The recording isn’t ready yet — please check again a little later.', 404)
    return json({ title: rec.title, recorded_at: rec.recorded_at, duration_sec: rec.duration_sec, video_url: media.video_url, audio_url: media.audio_url, summary: rec.summary ?? null, transcript: rec.transcript ?? null, notes: rec.notes ?? null })
  }

  // ---- from the app ----
  const asCaller = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } },
  })
  const { data: me } = await asCaller.auth.getUser()
  if (!me.user) return fail('Please log in again.', 401)

  if (action === 'audience_now') {
    // the webinar is saved in the app: its participants registered on Zoom straight away (only someone who can see it)
    const { data: w } = await asCaller.from('webinars').select('id, tenant_id, title, audience, audience_courses, audience_exclude_courses, archived_at').eq('id', String(b.webinar_id ?? '')).maybeSingle()
    if (!w || w.archived_at) return fail('Webinar not found.', 404)
    if (w.audience !== 'csv' && w.audience !== 'courses') return json({ registered: 0 })
    // "Need registration?" off: nobody is registered (webinar_reg_event gives no date)
    try {
      return json(await audienceNow(admin, w as Row))
    } catch (e) {
      return fail((e as Error).message)
    }
  }

  if (action === 'test') {
    // only people who can read the keys (row security)
    const { data: row } = await ownRow(asCaller, admin, String(b.id), 'zoom', '*')
    if (!row) return fail('Account not found.', 404)
    const acc = toAccount(row)
    tokens.delete(acc.id)
    try {
      const u = await zoom(acc, 'GET', `/users/${hostOf(acc)}`)
      await admin.from('integrations').update({ status: 'connected', last_error: null }).eq('id', acc.id)
      return json({ ok: true, user: { name: [u.first_name, u.last_name].filter(Boolean).join(' '), email: u.email, type: u.type } })
    } catch (e) {
      await admin.from('integrations').update({ status: 'error', last_error: (e as Error).message }).eq('id', acc.id)
      return fail((e as Error).message)
    }
  }

  if (action === 'past_list' || action === 'past_import') {
    // Auto-import recordings → Import past recordings: a watched meeting ID's cloud recordings from the last 60 days on Zoom
    // (they came before the ID was on the list, so Zoom's webhook skipped them); the picked ones are imported like the webhook does
    const { data: row } = await ownRow(asCaller, admin, String(b.integration_id), 'zoom', '*')
    if (!row) return fail('Account not found.', 404)
    const acc = toAccount(row)
    const zoomId = String(b.zoom_meeting_id ?? '').replace(/\D/g, '')
    if (!zoomId) return fail('No meeting ID.')
    // Manual import: any meeting ID, into the member picked (not added to the auto-import list)
    const manualMember = b.member_id ? String(b.member_id) : ''
    if (manualMember) {
      const { data: mem } = await admin.from('tenant_members').select('id').eq('id', manualMember).eq('tenant_id', acc.tenant_id).maybeSingle()
      if (!mem) return fail('Team member not found.')
    } else {
      const { data: watched } = await admin.from('zoom_watched_meetings').select('id').eq('integration_id', acc.id).eq('zoom_meeting_id', zoomId).limit(1)
      if (!watched?.length) return fail('Add this meeting ID to Auto-import recordings first.')
    }
    // the account's recordings, 30 days at a time (Zoom's limit), only this meeting ID
    const found: Row[] = []
    try {
      const day = (d: Date) => d.toISOString().slice(0, 10)
      for (let w = 0; w < 2; w++) {
        const to = new Date(Date.now() - w * 30 * 86_400_000 + 86_400_000)
        const from = new Date(to.getTime() - 30 * 86_400_000)
        let next = ''
        do {
          const page = await zoom(acc, 'GET', `/users/${hostOf(acc)}/recordings?${new URLSearchParams({ from: day(from), to: day(to), page_size: '300', ...(next ? { next_page_token: next } : {}) })}`)
          for (const m of ((page.meetings as Row[]) ?? [])) if (String(m.id) === zoomId) found.push(m)
          next = String(page.next_page_token ?? '')
        } while (next)
      }
    } catch (e) {
      return fail((e as Error).message)
    }
    const uniq = [...new Map(found.map((m) => [String(m.uuid), m])).values()]
    const { data: have } = uniq.length
      ? await admin.from('meeting_recordings').select('zoom_uuid').eq('tenant_id', acc.tenant_id).in('zoom_uuid', uniq.map((m) => String(m.uuid)))
      : { data: [] }
    const done = new Set(((have ?? []) as { zoom_uuid: string }[]).map((x) => x.zoom_uuid))
    if (action === 'past_list') {
      return json({
        recordings: uniq
          .map((m) => {
            const files = ((m.recording_files as Row[]) ?? []) as Row[]
            return {
              uuid: String(m.uuid),
              topic: String(m.topic ?? ''),
              start_time: String(m.start_time ?? ''),
              duration: Number(m.duration ?? 0),
              size: Number(m.total_size ?? 0) || files.reduce((t, f) => t + (Number(f.file_size) || 0), 0),
              ready: files.some((f) => ['MP4', 'M4A'].includes(String(f.file_type)) && (!f.status || f.status === 'completed')),
              imported: done.has(String(m.uuid)),
            }
          })
          .sort((a, b2) => b2.start_time.localeCompare(a.start_time)),
      })
    }
    const want = new Set(((b.uuids ?? []) as unknown[]).map(String))
    const account = String((row.config as Record<string, string> | null)?.account_id || (row.config as Record<string, string> | null)?.zoom_account_id || '')
    if (!account && !manualMember) return fail('This Zoom account has no Zoom account ID saved: open its settings and press Save, or reconnect it.')
    let imported = 0
    const problems: string[] = []
    for (const m of uniq.filter((x) => want.has(String(x.uuid)) && !done.has(String(x.uuid)))) {
      const { data, error } = manualMember
        ? await admin.rpc('zoom_import_recording_for', { p_integration: acc.id, p_member: manualMember, p_rec: { ...m, id: String(m.id) } })
        : await admin.rpc('zoom_import_recording', { p_account: account, p_rec: { ...m, id: String(m.id) } })
      if (error) problems.push(error.message)
      else imported += Number((data as { imported?: number } | null)?.imported ?? 0)
    }
    if (!imported && problems.length) return fail(problems[0])
    return json({ ok: true, imported })
  }

  if (action === 'account_meetings' || action === 'account_meetings_import') {
    // Zoom settings → Import meetings: this Zoom account's meetings made in Zoom (not from BizDock) — coming ones (into the
    // calendar) and the last 60 days' recorded ones (video, AI transcript, Drive, like Auto-import) — into a team member's account
    const { data: row } = await ownRow(asCaller, admin, String(b.integration_id), 'zoom', '*')
    if (!row) return fail('Account not found.', 404)
    const acc = toAccount(row)
    const day = (d: Date) => d.toISOString().slice(0, 10)
    type Item = { key: string; kind: 'upcoming' | 'past'; zoom_id: string; uuid: string | null; topic: string; start_time: string; duration: number; join_url: string | null; ready: boolean; rec: Row | null }
    const items: Item[] = []
    // coming meetings (a recurring one: its next date); an app without the list scope still gets the recorded ones
    let upcomingNote: string | null = null
    try {
      let next = ''
      do {
        const page = await zoom(acc, 'GET', `/users/${hostOf(acc)}/meetings?${new URLSearchParams({ type: 'upcoming', page_size: '300', ...(next ? { next_page_token: next } : {}) })}`)
        for (const m of ((page.meetings as Row[]) ?? []))
          items.push({ key: `u:${m.id}:${m.start_time ?? ''}`, kind: 'upcoming', zoom_id: String(m.id), uuid: null, topic: String(m.topic ?? ''), start_time: String(m.start_time ?? ''), duration: Number(m.duration ?? 0), join_url: (m.join_url as string) ?? null, ready: true, rec: null })
        next = String(page.next_page_token ?? '')
      } while (next)
    } catch (e) {
      const msg = (e as Error).message
      if (!/scope|permission|4711/i.test(msg)) return fail(msg)
      upcomingNote = 'Coming meetings can’t be read yet: add the scope meeting:read:list_meetings:admin to this account’s Zoom app (Marketplace → your app → Scopes), then Sync again. Recorded meetings are below.'
    }
    try {
      // held meetings with a cloud recording, last 60 days (30 days a call: Zoom's limit)
      for (let w = 0; w < 2; w++) {
        const to = new Date(Date.now() - w * 30 * 86_400_000 + 86_400_000)
        const from = new Date(to.getTime() - 30 * 86_400_000)
        let nx = ''
        do {
          const page = await zoom(acc, 'GET', `/users/${hostOf(acc)}/recordings?${new URLSearchParams({ from: day(from), to: day(to), page_size: '300', ...(nx ? { next_page_token: nx } : {}) })}`)
          for (const m of ((page.meetings as Row[]) ?? [])) {
            const files = ((m.recording_files as Row[]) ?? []) as Row[]
            items.push({ key: `p:${m.uuid}`, kind: 'past', zoom_id: String(m.id), uuid: String(m.uuid), topic: String(m.topic ?? ''), start_time: String(m.start_time ?? ''), duration: Number(m.duration ?? 0), join_url: null,
              ready: files.some((f) => ['MP4', 'M4A'].includes(String(f.file_type)) && (!f.status || f.status === 'completed')), rec: m })
          }
          nx = String(page.next_page_token ?? '')
        } while (nx)
      }
    } catch (e) {
      const msg = (e as Error).message
      return fail(/scope|permission|4711|does not contain/i.test(msg) ? `Zoom didn’t allow reading the recordings (${msg}). Add the scope cloud_recording:read:list_user_recordings:admin to this account’s Zoom app, then try again.` : msg)
    }
    const uniq = [...new Map(items.map((x) => [x.key, x])).values()]
    // already in BizDock: coming ones by Zoom meeting ID + date, recorded ones by the recording's uuid
    const ids = [...new Set(uniq.filter((x) => x.kind === 'upcoming').map((x) => x.zoom_id))]
    const uuids = uniq.filter((x) => x.kind === 'past').map((x) => x.uuid as string)
    const { data: mts } = ids.length ? await admin.from('meetings').select('id, zoom_meeting_id, meeting_date, start_time').eq('tenant_id', acc.tenant_id).in('zoom_meeting_id', ids) : { data: [] }
    const { data: recs } = uuids.length
      ? await admin.from('meeting_recordings').select('zoom_uuid, meeting_id, copy_status, copy_error, ai_status, ai_error, drive_status, drive_error, bz_status').eq('tenant_id', acc.tenant_id).in('zoom_uuid', uuids)
      : { data: [] }
    const ist = (iso: string) => {
      const d = new Date(new Date(iso).getTime() + 330 * 60_000).toISOString()
      return { date: d.slice(0, 10), time: d.slice(11, 16) }
    }
    const meetingOf = (x: Item) => ((mts ?? []) as Row[]).find((m) => String(m.zoom_meeting_id) === x.zoom_id && String(m.meeting_date) === ist(x.start_time).date)
    const recOf = (x: Item) => ((recs ?? []) as Row[]).find((r) => r.zoom_uuid === x.uuid)

    if (action === 'account_meetings') {
      return json({
        note: upcomingNote,
        meetings: uniq
          .map((x) => {
            const m = x.kind === 'upcoming' ? meetingOf(x) : null
            const r = x.kind === 'past' ? recOf(x) : null
            return { key: x.key, kind: x.kind, zoom_id: x.zoom_id, topic: x.topic, start_time: x.start_time, duration: x.duration, ready: x.ready,
              meeting_id: (m?.id as string) ?? (r?.meeting_id as string) ?? null,
              rec: r ? { copy: r.copy_status, ai: r.ai_status, drive: r.drive_status, error: r.copy_error ?? r.ai_error ?? r.drive_error ?? null } : null }
          })
          .sort((a, b2) => b2.start_time.localeCompare(a.start_time)),
      })
    }

    // import the picked ones into the member's account
    const member = String(b.member_id ?? '')
    const { data: mem } = await admin.from('tenant_members').select('id').eq('id', member).eq('tenant_id', acc.tenant_id).maybeSingle()
    if (!mem) return fail('Pick the team member.')
    const want = new Set(((b.keys ?? []) as unknown[]).map(String))
    let imported = 0
    const problems: string[] = []
    for (const x of uniq.filter((y) => want.has(y.key))) {
      if (x.kind === 'past') {
        if (recOf(x) || !x.rec) continue
        const { data, error } = await admin.rpc('zoom_import_recording_for', { p_integration: acc.id, p_member: member, p_rec: { ...x.rec, id: String(x.rec.id) } })
        if (error) problems.push(error.message)
        else imported += Number((data as { imported?: number } | null)?.imported ?? 0)
        continue
      }
      if (meetingOf(x)) continue
      try {
        const r = (await upsertZoomMeeting(admin, acc, x.zoom_id, member)) as { added?: number; skipped?: string } | null
        if (r?.skipped) problems.push(r.skipped)
        else imported += Math.max(1, Number(r?.added ?? 0))
      } catch (e) {
        problems.push((e as Error).message)
      }
    }
    if (!imported && problems.length) return fail(problems[0])
    return json({ ok: true, imported, problems })
  }

  if (action === 'link_check') {
    // Check Zoom for recording: a meeting with a pasted Zoom link (BizDock didn't create it in Zoom). Each Zoom account of the
    // workspace is asked for that meeting ID's sessions on the meeting's day; a finished recording closest to the meeting's
    // time is attached (the same match Zoom's webhook uses), then copied, summarised, sent to Drive like any other
    const { data: seen } = await asCaller.from('meetings').select('id').eq('id', String(b.id)).maybeSingle()
    if (!seen) return fail('Not found.', 404)
    const { data: m } = await admin.from('meetings').select('id, tenant_id, meeting_date, link_zoom_id').eq('id', String(b.id)).maybeSingle()
    if (!m?.link_zoom_id) return fail('This meeting has no Zoom meeting link.')
    const { data: accs } = await admin.from('integrations').select('id').eq('tenant_id', m.tenant_id).eq('provider', 'zoom').eq('is_enabled', true)
    if (!accs?.length) return fail('No Zoom account is connected in System Connections.')
    const day = String(m.meeting_date)
    let added = 0
    let processing = 0
    let sessions = 0
    let reached = false
    const problems: string[] = []
    for (const { id: accId } of accs as { id: string }[]) {
      const a = await loadAccount(admin, accId)
      if (!a) continue
      // the meeting ID's sessions held that day (± a day around midnight), else its latest one
      const keys = new Set<string>()
      try {
        const got = await zoom(a, 'GET', `/past_meetings/${m.link_zoom_id}/instances`)
        reached = true
        for (const x of ((got.meetings as Row[]) ?? [])) {
          if (!x.uuid || !x.start_time) continue
          const d = istDay(String(x.start_time))
          const near = Math.abs(Date.parse(`${d}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`)) <= 86_400_000
          if (near) keys.add(String(x.uuid))
        }
      } catch (e) {
        // not a meeting of this account (or no meeting:read): try the next one
        if (!(e instanceof ZoomError && (e.status === 404 || e.status === 400 || e.code === 3001))) problems.push((e as Error).message)
      }
      const recs: Row[] = []
      if (keys.size) {
        for (const k of keys) {
          try {
            recs.push(await zoom(a, 'GET', `/meetings/${uuidPath(k)}/recordings`))
          } catch (e) {
            if (!(e instanceof ZoomError && (e.status === 404 || e.code === 3301))) problems.push((e as Error).message)
          }
        }
      } else {
        try {
          const rec = await zoom(a, 'GET', `/meetings/${m.link_zoom_id}/recordings`)
          reached = true
          recs.push(rec)
        } catch (e) {
          if (!(e instanceof ZoomError && (e.status === 404 || e.status === 400 || e.code === 3301 || e.code === 3001))) problems.push((e as Error).message)
        }
      }
      for (const rec of recs) {
        if (!rec.uuid || !rec.start_time) continue
        const { data: match } = await admin.rpc('zoom_link_meeting_for', { p_tenant: m.tenant_id, p_zoom_id: String(m.link_zoom_id), p_start: rec.start_time })
        if (match !== m.id) continue
        const media = ((rec.recording_files as Row[]) ?? []).filter((f) => f.download_url && (f.file_type === 'MP4' || f.file_type === 'M4A'))
        if (!media.length) continue
        if (media.some((f) => f.status && f.status !== 'completed')) {
          processing++
          continue
        }
        const { data: res, error } = await admin.rpc('zoom_attach_recording', { p_meeting: m.id, p_integration: a.id, p_rec: rec })
        if (error) problems.push(error.message)
        else if (res === 'added') added++
        else if (res === 'already') sessions++
      }
    }
    if (added) return json({ ok: true, added, note: `Recording found on Zoom — it's being copied now; the summary follows in a few minutes.` })
    if (processing) return json({ ok: true, added: 0, note: 'Zoom is still processing the recording. Please check again in a few minutes.' })
    if (sessions) return json({ ok: true, added: 0, note: 'This meeting’s Zoom recording is already here.' })
    if (problems.length) return fail(problems[0])
    if (!reached) return fail('This Zoom meeting isn’t in any Zoom account connected in System Connections.')
    return json({ ok: true, added: 0, note: 'No cloud recording on Zoom for this meeting yet (was cloud recording on?).' })
  }

  if (action === 'rec_ai') {
    // the caller must be able to see the recording; it's queued (the worker runs every minute)
    const { data: seen } = await asCaller.from('meeting_recordings').select('id').eq('id', String(b.id)).maybeSingle()
    if (!seen) return fail('Not found.', 404)
    // Write again: the transcript is made again from the audio (Gemini, then checked by Claude), Zoom's own included —
    // when BizDock keeps the audio or video (or copies it again); a link-only recording keeps its transcript
    const { data: cur } = await admin.from('meeting_recordings').select('audio_path, video_path, source').eq('id', String(b.id)).maybeSingle()
    // a Zoom recording without BizDock's copy: read again from Zoom / BizDock Drive
    const hasFile = !!(cur?.audio_path || cur?.video_path || b.copy || cur?.source === 'zoom')
    await admin
      .from('meeting_recordings')
      .update({ ai_status: 'waiting', ai_tries: 0, ai_error: null, ...(hasFile ? { transcript: null } : {}), ...(b.copy ? { copy_status: 'waiting', copy_tries: 0, copy_error: null } : {}) })
      .eq('id', String(b.id))
    return json({ ok: true })
  }

  if (action === 'rec_play') {
    // the caller must be able to see the recording; links last 6 hours
    const { data: seen } = await asCaller.from('meeting_recordings').select('id').eq('id', String(b.id)).maybeSingle()
    if (!seen) return fail('Not found.', 404)
    const { data: rec } = await admin.from('meeting_recordings').select('*').eq('id', String(b.id)).maybeSingle()
    if (!rec) return fail('Not found.', 404)
    return json(await playUrls(admin, rec, 6 * 3600))
  }

  if (action === 'start') {
    // Join (as the host): Zoom's start link lasts ~2 hours, so a fresh one each time; plus the host key to claim host
    const kind = b.kind === 'event' ? 'event' : 'meeting'
    const table = kind === 'meeting' ? 'meetings' : 'events'
    const { data: seen } = await asCaller.from(table).select('id').eq('id', String(b.id)).maybeSingle()
    if (!seen) return fail('Not found.', 404)
    const { data: row } = await admin.from(table).select('*').eq('id', String(b.id)).maybeSingle()
    const zoomId = kind === 'meeting' ? row?.zoom_meeting_id : row?.zoom_webinar_id
    const a = await loadAccount(admin, row?.zoom_account_id)
    if (!row || !zoomId || !a) return fail('No Zoom meeting on this one.')
    const { data: integ } = await admin.from('integrations').select('config').eq('id', a.id).maybeSingle()
    const hostKey = String((integ?.config as Row | null)?.host_key ?? '').trim() || null
    try {
      const m = await zoom(a, 'GET', `/${kind === 'event' && row.zoom_kind === 'webinar' ? 'webinars' : 'meetings'}/${zoomId}`)
      const startUrl = String(m.start_url ?? '')
      return json({ start_url: startUrl || null, join_url: m.join_url ?? null, host_key: hostKey })
    } catch (e) {
      return json({ start_url: null, join_url: null, host_key: hostKey, error: (e as Error).message })
    }
  }

  if (action === 'pull' || action === 'sync') {
    const kind = b.kind === 'event' ? 'event' : 'meeting'
    // the caller must be able to see it
    const { data: seen } = await asCaller.from(kind === 'meeting' ? 'meetings' : 'events').select('id').eq('id', String(b.id)).maybeSingle()
    if (!seen) return fail('Not found.', 404)
    try {
      if (action === 'sync') {
        const r = kind === 'event' ? await syncEvent(admin, String(b.id)) : await syncMeeting(admin, String(b.id))
        return 'error' in r ? fail(String(r.error)) : json(r)
      }
      const r = await pull(admin, kind, String(b.id), true)
      return 'error' in r ? fail(String(r.error)) : json(r)
    } catch (e) {
      return fail((e as Error).message)
    }
  }
  return fail('Unknown action')
})
