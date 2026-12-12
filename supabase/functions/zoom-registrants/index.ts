// zoom-registrants: meetings with Zoom registration ("Needs registration") → who registered on Zoom's form comes into
// BizDock as a lead (public.meeting_regs_save: matched by phone, else email; a new lead when there is a phone), per session.
//   cron (x-cron-secret, every 5 minutes): the meetings due (public.meeting_regs_due)
//   pull { meeting_id } (a signed-in team member who can see the meeting): that meeting now
// Webinar dates too (public.event_regs_due / event_regs_save): the webinar's registration questions are put on each date's
// Zoom form, and who registers there becomes a lead + a webinar registration (so the webinar's workflows run for them).
// A separate function, so the shared `zoom` function is not touched.
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2.49.4'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-secret',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
const fail = (message: string, status = 400) => json({ error: message }, status)

type Row = Record<string, unknown>
type Account = { id: string; account_id: string; client_id: string; client_secret: string; oauth: boolean }

async function platformSecret(db: SupabaseClient, key: string): Promise<string> {
  const { data } = await db.from('platform_secrets').select('value').eq('key', key).maybeSingle()
  const saved = String((data as { value?: string } | null)?.value ?? '').trim()
  return saved || (Deno.env.get(key) ?? '').trim()
}

const tokens = new Map<string, { token: string; until: number }>()
async function tokenFor(db: SupabaseClient, a: Account): Promise<string> {
  const hit = tokens.get(a.id)
  if (hit && hit.until > Date.now() + 60_000) return hit.token
  if (a.oauth) {
    // connected with BizDock's Zoom app: the saved token, renewed with its refresh key when it runs out
    const read = async () => (await db.from('zoom_oauth_tokens').select('*').eq('integration_id', a.id).maybeSingle()).data as { access_token: string; refresh_token: string; expires_at: string } | null
    const t = await read()
    if (!t) throw new Error('Zoom connection lost: press Reconnect in System Connections.')
    if (Date.parse(t.expires_at) > Date.now() + 60_000) {
      tokens.set(a.id, { token: t.access_token, until: Date.parse(t.expires_at) })
      return t.access_token
    }
    const id = await platformSecret(db, 'ZOOM_OAUTH_CLIENT_ID')
    const secret = await platformSecret(db, 'ZOOM_OAUTH_CLIENT_SECRET')
    const res = await fetch(`https://zoom.us/oauth/token?grant_type=refresh_token&refresh_token=${encodeURIComponent(t.refresh_token)}`, {
      method: 'POST',
      headers: { Authorization: `Basic ${btoa(`${id}:${secret}`)}` },
    })
    const body = await res.json().catch(() => ({}))
    if (!res.ok || !body.access_token) {
      const now = await read()
      if (now && now.refresh_token !== t.refresh_token && Date.parse(now.expires_at) > Date.now() + 60_000) {
        tokens.set(a.id, { token: now.access_token, until: Date.parse(now.expires_at) })
        return now.access_token
      }
      throw new Error(`Zoom connection lost (${body.reason ?? body.error ?? res.status}): press Reconnect in System Connections.`)
    }
    const next = { access_token: String(body.access_token), refresh_token: String(body.refresh_token ?? t.refresh_token), expires_at: new Date(Date.now() + (Number(body.expires_in) || 3600) * 1000).toISOString() }
    await db.from('zoom_oauth_tokens').update({ ...next, scope: body.scope ?? null, updated_at: new Date().toISOString() }).eq('integration_id', a.id).eq('refresh_token', t.refresh_token)
    tokens.set(a.id, { token: next.access_token, until: Date.parse(next.expires_at) })
    return next.access_token
  }
  const res = await fetch(`https://zoom.us/oauth/token?grant_type=account_credentials&account_id=${encodeURIComponent(a.account_id.trim())}`, {
    method: 'POST',
    headers: { Authorization: `Basic ${btoa(`${a.client_id.trim()}:${a.client_secret.trim()}`)}` },
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok || !body.access_token) throw new Error(`Zoom login failed: ${body.reason ?? body.error ?? res.status}.`)
  tokens.set(a.id, { token: body.access_token, until: Date.now() + (Number(body.expires_in) || 3600) * 1000 })
  return body.access_token
}

async function zoomGet(db: SupabaseClient, a: Account, path: string, method = 'GET', payload?: unknown) {
  const res = await fetch(`https://api.zoom.us/v2${path}`, {
    method,
    headers: { Authorization: `Bearer ${await tokenFor(db, a)}`, ...(payload ? { 'Content-Type': 'application/json' } : {}) },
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
  if (!res.ok) throw new Error(String(body.message ?? `Zoom error ${res.status}`))
  return body
}

async function loadAccount(db: SupabaseClient, id: string): Promise<Account | null> {
  const { data } = await db.from('integrations').select('*').eq('id', id).eq('provider', 'zoom').maybeSingle()
  if (!data || !data.is_enabled) return null
  const c = (data.config ?? {}) as Record<string, string>
  return { id: String(data.id), account_id: c.account_id ?? '', client_id: c.client_id ?? '', client_secret: c.client_secret ?? '', oauth: c.auth === 'oauth' }
}

/** one session: every approved registrant (all pages) → meeting_regs_save */
async function pullOne(db: SupabaseClient, m: { id: string; zoom_account_id: string; zoom_meeting_id: string; zoom_occurrence_id: string | null }) {
  try {
    const a = await loadAccount(db, m.zoom_account_id)
    if (!a) throw new Error('The Zoom account is off or removed.')
    const regs: Row[] = []
    let next = ''
    for (let i = 0; i < 20; i++) {
      const q = new URLSearchParams({ status: 'approved', page_size: '300' })
      if (m.zoom_occurrence_id) q.set('occurrence_id', m.zoom_occurrence_id)
      if (next) q.set('next_page_token', next)
      const page = await zoomGet(db, a, `/meetings/${encodeURIComponent(m.zoom_meeting_id)}/registrants?${q}`)
      regs.push(...((page.registrants as Row[]) ?? []))
      next = String(page.next_page_token ?? '')
      if (!next) break
    }
    const { data, error } = await db.rpc('meeting_regs_save', { p_meeting: m.id, p_regs: regs })
    if (error) throw new Error(error.message)
    return { id: m.id, found: regs.length, ...(data as Row) }
  } catch (e) {
    const msg = (e as Error).message
    await db.rpc('meeting_regs_save', { p_meeting: m.id, p_regs: [], p_error: msg })
    return { id: m.id, error: msg }
  }
}

/** every approved registrant of a Zoom meeting / webinar (one occurrence when given) */
async function registrants(db: SupabaseClient, a: Account, base: string, zoomId: string, occurrence: string | null) {
  const regs: Row[] = []
  let next = ''
  for (let i = 0; i < 20; i++) {
    const q = new URLSearchParams({ status: 'approved', page_size: '300' })
    if (occurrence) q.set('occurrence_id', occurrence)
    if (next) q.set('next_page_token', next)
    const page = await zoomGet(db, a, `/${base}/${encodeURIComponent(zoomId)}/registrants?${q}`)
    regs.push(...((page.registrants as Row[]) ?? []))
    next = String(page.next_page_token ?? '')
    if (!next) break
  }
  return regs
}

// Zoom's own registration fields; last name and phone are always asked (required) on a webinar date's form
const ZOOM_FIELDS = ['address', 'city', 'country', 'zip', 'state', 'phone', 'industry', 'org', 'job_title', 'purchasing_time_frame', 'role_in_purchase_process', 'no_of_employees', 'comments']
/** optional = the CRM also registers people on a webinar date's form without answers (workflow step, students of courses):
 *  nothing but last name / phone is required there (name, email and phone are always in the CRM) */
function questionsBody(qs: Row[], optional = false) {
  const all = (qs ?? []).filter((q) => String(q.title ?? '').trim() || ZOOM_FIELDS.includes(String(q.field ?? '')))
  const fields = new Map<string, boolean>([['last_name', true], ['phone', true]])
  for (const q of all) if (ZOOM_FIELDS.includes(String(q.field ?? ''))) fields.set(String(q.field), String(q.field) === 'phone' ? true : !optional && !!q.required)
  const own = all.filter((q) => !ZOOM_FIELDS.includes(String(q.field ?? '')) && String(q.title ?? '').trim())
  return {
    questions: [...fields].map(([field_name, required]) => ({ field_name, required })),
    custom_questions: own.map((q) => ({
      title: String(q.title).trim().slice(0, 300),
      type: q.type === 'single' ? 'single' : 'short',
      required: !optional && !!q.required,
      ...(q.type === 'single' ? { answers: ((q.answers as string[]) ?? []).map((x) => String(x).trim()).filter(Boolean) } : {}),
    })),
  }
}

type EventDue = { id: string; zoom_account_id: string; zoom_id: string; zoom_kind: string; questions: Row[]; q_hash: string; need_q: boolean; audience?: string }
/** one webinar date: its questions on Zoom's form when changed, then its registrants → event_regs_save */
async function pullEvent(db: SupabaseClient, e: EventDue) {
  try {
    const a = await loadAccount(db, e.zoom_account_id)
    if (!a) throw new Error('The Zoom account is off or removed.')
    const base = e.zoom_kind === 'webinar' ? 'webinars' : 'meetings'
    let qHash: string | null = null
    let qNote: string | null = null
    if (e.need_q) {
      try {
        await zoomGet(db, a, `/${base}/${encodeURIComponent(e.zoom_id)}/registrants/questions`, 'PATCH', questionsBody(e.questions, true))
        qHash = e.q_hash
      } catch (x) {
        qNote = `questions: ${(x as Error).message}`
      }
    }
    const regs = await registrants(db, a, base, e.zoom_id, null)
    const { data, error } = await db.rpc('event_regs_save', { p_event: e.id, p_regs: regs, p_q_hash: qHash })
    if (error) throw new Error(error.message)
    return { event: e.id, found: regs.length, ...(data as Row), ...(qNote ? { note: qNote } : {}) }
  } catch (x) {
    const msg = (x as Error).message
    await db.rpc('event_regs_save', { p_event: e.id, p_regs: [], p_error: msg })
    return { event: e.id, error: msg }
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return fail('Use POST', 405)
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })
  let b: Row
  try {
    b = await req.json()
  } catch {
    return fail('Bad request')
  }
  const action = String(b.action ?? '')

  const cronHeader = req.headers.get('x-cron-secret')
  if (cronHeader) {
    const { data: secret } = await admin.rpc('workflow_cron_secret')
    if (!secret || cronHeader !== secret) return fail('Not allowed', 401)
    if (action !== 'cron') return fail('Unknown action')
    const { data: due, error } = await admin.rpc('meeting_regs_due', { p_limit: 20 })
    if (error) return fail(error.message, 500)
    const done = []
    for (const m of (due ?? []) as { id: string; zoom_account_id: string; zoom_meeting_id: string; zoom_occurrence_id: string | null }[]) done.push(await pullOne(admin, m))
    const { data: evs } = await admin.rpc('event_regs_due', { p_limit: 20 })
    for (const e of (evs ?? []) as EventDue[]) done.push(await pullEvent(admin, e))
    return json({ done })
  }

  if (action === 'pull') {
    // a team member who can see this meeting (row security decides)
    const auth = req.headers.get('Authorization') ?? ''
    const asCaller = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } })
    const { data: seen } = await asCaller.from('meetings').select('id').eq('id', String(b.meeting_id ?? '')).maybeSingle()
    if (!seen) return fail('Meeting not found', 404)
    const { data: m } = await admin.from('meetings').select('id, zoom_account_id, zoom_meeting_id, zoom_occurrence_id, needs_registration').eq('id', String(b.meeting_id)).maybeSingle()
    if (!m || !m.needs_registration || !m.zoom_meeting_id || !m.zoom_account_id) return fail('This meeting has no Zoom registration.')
    return json(await pullOne(admin, m as { id: string; zoom_account_id: string; zoom_meeting_id: string; zoom_occurrence_id: string | null }))
  }
  if (action === 'pull_event') {
    // a team member who can see this webinar date (row security decides)
    const auth = req.headers.get('Authorization') ?? ''
    const asCaller = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } })
    const { data: seen } = await asCaller.from('events').select('id').eq('id', String(b.event_id ?? '')).maybeSingle()
    if (!seen) return fail('Webinar date not found', 404)
    const { data: e } = await admin.from('events').select('id, zoom_account_id, zoom_webinar_id, zoom_kind, webinar:webinars(reg_questions)').eq('id', String(b.event_id)).maybeSingle()
    if (!e || !e.zoom_webinar_id || !e.zoom_account_id) return fail('This date is not on Zoom yet.')
    const qs = ((e as unknown as { webinar: { reg_questions: Row[] } | null }).webinar?.reg_questions ?? []) as Row[]
    return json(await pullEvent(admin, { id: String(e.id), zoom_account_id: String(e.zoom_account_id), zoom_id: String(e.zoom_webinar_id), zoom_kind: String(e.zoom_kind ?? 'meeting'), questions: qs, q_hash: '', need_q: false }))
  }
  return fail('Unknown action')
})
