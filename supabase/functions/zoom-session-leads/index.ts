// zoom-session-leads: a Zoom meeting held outside BizDock (public.zoom_session_sources, e.g. the Sunday AI Live Session,
// registration on with name, email and phone). For each of its sessions that has ended (Zoom's past instances):
// participants (report, else past_meetings) + registrants → people; already in the CRM (same phone, else email) → an
// attendance note on the lead; not in the CRM and with a phone → a new lead (source's business, tags e.g. Zoom).
// Each session is done once (zoom_session_runs); who attended is kept in zoom_session_people.
//
//   POST { action: 'cron' } + x-cron-secret                  every source switched on (pg_cron hourly)
//   POST { action: 'run', source_id, since_days? } + x-cron-secret   one source now
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2.49.4'
import { platformSecret } from '../_shared/platform-secret.ts'

type Row = Record<string, unknown>
type Account = { id: string; account_id: string; client_id: string; client_secret: string; oauth: boolean }
class ZoomError extends Error {
  constructor(message: string, public status = 0, public code = 0) {
    super(message)
  }
}
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { 'Content-Type': 'application/json' } })

// ---------------- Zoom login (as in the zoom function) ----------------
const tokens = new Map<string, { token: string; until: number }>()
async function tokenFor(db: SupabaseClient, a: Account): Promise<string> {
  const hit = tokens.get(a.id)
  if (hit && hit.until > Date.now() + 60_000) return hit.token
  if (a.oauth) return oauthToken(db, a)
  const res = await fetch(`https://zoom.us/oauth/token?grant_type=account_credentials&account_id=${encodeURIComponent(a.account_id.trim())}`, {
    method: 'POST',
    headers: { Authorization: `Basic ${btoa(`${a.client_id.trim()}:${a.client_secret.trim()}`)}` },
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok || !body.access_token) throw new ZoomError(`Zoom login failed: ${body.reason ?? body.error ?? res.status}`, res.status)
  tokens.set(a.id, { token: body.access_token, until: Date.now() + (Number(body.expires_in) || 3600) * 1000 })
  return body.access_token
}
/** connected with Zoom (BizDock's app): the saved token, else renewed with its refresh key (another call may have renewed it) */
async function oauthToken(db: SupabaseClient, a: Account): Promise<string> {
  const read = async () => (await db.from('zoom_oauth_tokens').select('*').eq('integration_id', a.id).maybeSingle()).data as { access_token: string; refresh_token: string; expires_at: string } | null
  const keep = (t: { access_token: string; expires_at: string }) => {
    tokens.set(a.id, { token: t.access_token, until: Date.parse(t.expires_at) })
    return t.access_token
  }
  const t = await read()
  if (!t) throw new ZoomError('Zoom connection lost (no login saved): press Reconnect in System Connections.', 401)
  if (Date.parse(t.expires_at) > Date.now() + 60_000) return keep(t)
  const id = await platformSecret(db, 'ZOOM_OAUTH_CLIENT_ID')
  const secret = await platformSecret(db, 'ZOOM_OAUTH_CLIENT_SECRET')
  const res = await fetch(`https://zoom.us/oauth/token?grant_type=refresh_token&refresh_token=${encodeURIComponent(t.refresh_token)}`, {
    method: 'POST',
    headers: { Authorization: `Basic ${btoa(`${id}:${secret}`)}` },
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok || !body.access_token) {
    const now = await read()
    if (now && now.refresh_token !== t.refresh_token && Date.parse(now.expires_at) > Date.now() + 60_000) return keep(now)
    const msg = `Zoom connection lost (${String(body.reason ?? body.error ?? res.status)}): press Reconnect in System Connections.`
    await db.from('integrations').update({ status: 'error', last_error: msg }).eq('id', a.id)
    throw new ZoomError(msg, 401)
  }
  const next = { access_token: String(body.access_token), refresh_token: String(body.refresh_token ?? t.refresh_token), expires_at: new Date(Date.now() + (Number(body.expires_in) || 3600) * 1000).toISOString() }
  await db.from('zoom_oauth_tokens').update({ ...next, scope: body.scope ?? null, updated_at: new Date().toISOString() }).eq('integration_id', a.id).eq('refresh_token', t.refresh_token)
  return keep(next)
}
async function zoom(db: SupabaseClient, a: Account, path: string) {
  const res = await fetch(`https://api.zoom.us/v2${path}`, { headers: { Authorization: `Bearer ${await tokenFor(db, a)}` } })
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
async function zoomAll(db: SupabaseClient, a: Account, path: string, key: string) {
  const out: Row[] = []
  let next = ''
  for (let i = 0; i < 30; i++) {
    const sep = path.includes('?') ? '&' : '?'
    const page = await zoom(db, a, `${path}${sep}page_size=300${next ? `&next_page_token=${encodeURIComponent(next)}` : ''}`)
    out.push(...((page[key] as Row[]) ?? []))
    next = String(page.next_page_token ?? '')
    if (!next) break
  }
  return out
}
// a meeting UUID that starts with / or has // must be encoded twice
const uuidPath = (u: string) => (u.startsWith('/') || u.includes('//') ? encodeURIComponent(encodeURIComponent(u)) : encodeURIComponent(u))
const low = (s: unknown) => String(s ?? '').trim().toLowerCase()
/** a phone → its last 10 digits (India), '' when it isn't one */
const phone10 = (s: unknown) => {
  const d = String(s ?? '').replace(/\D/g, '')
  return d.length >= 10 ? d.slice(-10) : ''
}
const istDate = (iso: string) => new Date(Date.parse(iso) + 330 * 60_000).toISOString().slice(0, 10)

async function runSource(db: SupabaseClient, src: Row, sinceDays: number) {
  const { data: acc } = await db.from('integrations').select('*').eq('id', String(src.integration_id)).eq('provider', 'zoom').maybeSingle()
  if (!acc || !acc.is_enabled) return { source: src.name, error: 'The Zoom account is not connected / switched off.' }
  const c = (acc.config ?? {}) as Record<string, string>
  const a: Account = { id: String(acc.id), account_id: c.account_id ?? '', client_id: c.client_id ?? '', client_secret: c.client_secret ?? '', oauth: c.auth === 'oauth' }
  const mid = String(src.zoom_meeting_id).replace(/\D/g, '')
  // sessions held: past instances of the meeting ID (a recurring meeting has one per date)
  const inst = ((await zoom(db, a, `/past_meetings/${mid}/instances`).catch(() => ({ meetings: [] }))).meetings as Row[]) ?? []
  const since = Date.now() - sinceDays * 86_400_000
  // ended: give Zoom 90 minutes after the start to make the report
  const due = inst.filter((m) => {
    const t = Date.parse(String(m.start_time ?? ''))
    return t > since && t < Date.now() - 90 * 60_000
  })
  const { data: done } = await db.from('zoom_session_runs').select('meeting_uuid').eq('source_id', String(src.id))
  const seen = new Set((done ?? []).map((r) => String(r.meeting_uuid)))
  const todo = due.filter((m) => !seen.has(String(m.uuid)))
  if (!todo.length) return { source: src.name, sessions: 0 }
  // the meeting's registrants (name, email, phone): one list for every date
  const regs = await zoomAll(db, a, `/meetings/${mid}/registrants?status=approved`, 'registrants').catch(() => [] as Row[])
  const regById = new Map(regs.map((r) => [String(r.id ?? ''), r]))
  const regByEmail = new Map(regs.map((r) => [low(r.email), r]))
  const out: Row[] = []
  for (const m of todo) {
    const uuid = String(m.uuid)
    let parts: Row[]
    try {
      parts = await zoomAll(db, a, `/report/meetings/${uuidPath(uuid)}/participants`, 'participants').catch((e) =>
        e instanceof ZoomError && /scope/i.test(e.message) ? zoomAll(db, a, `/past_meetings/${uuidPath(uuid)}/participants`, 'participants') : Promise.reject(e),
      )
    } catch (e) {
      // 3001: no report yet (try at the next run)
      out.push({ session: m.start_time, error: (e as Error).message })
      continue
    }
    // one person per registrant / email / name, minutes added up over rejoins
    const people = new Map<string, { name: string; email: string; phone: string; secs: number; join: string | null; leave: string | null }>()
    for (const p of parts) {
      const reg = regById.get(String(p.registrant_id ?? '')) ?? regByEmail.get(low(p.user_email))
      const email = low(p.user_email) || low(reg?.email)
      const phone = phone10(reg?.phone)
      const name = reg ? [reg.first_name, reg.last_name].filter(Boolean).join(' ').trim() || String(p.name ?? '') : String(p.name ?? '').trim()
      const key = phone || email || `name:${low(name)}`
      const cur = people.get(key) ?? { name, email, phone, secs: 0, join: null, leave: null }
      cur.secs += Number(p.duration) || 0
      const j = p.join_time ? String(p.join_time) : null
      const l = p.leave_time ? String(p.leave_time) : null
      if (j && (!cur.join || j < cur.join)) cur.join = j
      if (l && (!cur.leave || l > cur.leave)) cur.leave = l
      if (!cur.email && email) cur.email = email
      if (!cur.phone && phone) cur.phone = phone
      people.set(key, cur)
    }
    const list = [...people.values()]
    const { data: hits } = await db.rpc('zoom_session_match', {
      p_tenant: String(src.tenant_id),
      p_phones: list.map((p) => p.phone).filter(Boolean),
      p_emails: list.map((p) => p.email).filter(Boolean),
    })
    const byPhone = new Map<string, string>()
    const byEmail = new Map<string, string>()
    for (const h of (hits ?? []) as { lead_id: string; phone10: string; email: string }[]) {
      if (h.phone10) byPhone.set(h.phone10, h.lead_id)
      if (h.email) byEmail.set(h.email, h.lead_id)
    }
    const topic = String(src.name)
    const day = istDate(String(m.start_time))
    const { data: run, error: runErr } = await db
      .from('zoom_session_runs')
      .insert({ tenant_id: src.tenant_id, source_id: src.id, meeting_uuid: uuid, start_time: m.start_time, topic, participants: list.length })
      .select('id')
      .single()
    if (runErr) {
      out.push({ session: m.start_time, error: runErr.message })
      continue
    }
    let matched = 0
    let created = 0
    let noPhone = 0
    const rows: Row[] = []
    for (const p of list) {
      const minutes = Math.round(p.secs / 60)
      const note = `Attended the Zoom session “${topic}” on ${day} · ${minutes} min`
      let leadId = (p.phone && byPhone.get(p.phone)) || (p.email && byEmail.get(p.email)) || null
      let isNew = false
      if (leadId) {
        matched++
        await db.from('lead_activities').insert({ tenant_id: src.tenant_id, lead_id: leadId, kind: 'note', note })
      } else if (p.phone) {
        const { data: res, error } = await db.rpc('zoom_session_add_lead', {
          p_business: String(src.business_id),
          p_data: { name: p.name || 'Zoom guest', phone: p.phone, email: p.email || null, tags: ((src.tags as string[]) ?? ['Zoom']).join(','), lead_source: 'Zoom', note },
        })
        if (!error && res?.lead_id) {
          leadId = String(res.lead_id)
          isNew = res.status === 'created'
          if (isNew) created++
          else matched++
          byPhone.set(p.phone, leadId)
        }
      } else noPhone++
      rows.push({ tenant_id: src.tenant_id, run_id: run.id, lead_id: leadId, is_new: isNew, name: p.name || null, email: p.email || null, phone: p.phone || null, minutes, join_time: p.join, leave_time: p.leave })
    }
    for (let i = 0; i < rows.length; i += 500) await db.from('zoom_session_people').insert(rows.slice(i, i + 500))
    await db.from('zoom_session_runs').update({ matched, created_leads: created, no_phone: noPhone }).eq('id', run.id)
    out.push({ session: m.start_time, people: list.length, matched, created, no_phone: noPhone })
  }
  return { source: src.name, sessions: out }
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'Use POST' }, 405)
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })
  const cron = req.headers.get('x-cron-secret')
  if (!cron || (await db.rpc('workflow_cron_secret')).data !== cron) return json({ error: 'Not allowed' }, 403)
  const b = (await req.json().catch(() => ({}))) as Row
  try {
    if (b.action === 'run') {
      const { data: src } = await db.from('zoom_session_sources').select('*').eq('id', String(b.source_id ?? '')).maybeSingle()
      if (!src) return json({ error: 'No such source' }, 404)
      return json(await runSource(db, src, Number(b.since_days) || 14))
    }
    const { data: srcs } = await db.from('zoom_session_sources').select('*').eq('is_active', true)
    const out: unknown[] = []
    for (const s of srcs ?? []) out.push(await runSource(db, s, 14).catch((e) => ({ source: s.name, error: (e as Error).message })))
    return json({ ok: true, sources: out })
  } catch (e) {
    return json({ error: (e as Error).message }, 500)
  }
})
