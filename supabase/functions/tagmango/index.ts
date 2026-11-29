// tagmango: a workspace's TagMango (System Connections → TagMango: the API key + the dashboard address).
//
// TagMango's external API needs the key (Authorization: Bearer …) and the white-label dashboard address
// (x-whitelabel-host) on every call. BizDock pulls from it:
//   courses (mangoes)        → Masters → Courses (source TagMango)
//   transactions (paid)      → the person is a Student, with the purchase and its payment (refunds marked)
//   free sign-ups / no-pay   → the person is an Enquiry
// First everything (the import), then every 15 minutes what changed in the last day. Each run is logged in
// tagmango_events (System Connections → TagMango → Logs). Rows are saved by public.tagmango_import (in the database).
//
//   POST { action: 'cron' } + x-cron-secret       every minute (pg_cron): runs the import / the 15-minute refresh when due
//   POST { action: 'test', id }                   from the app (System Connections): check the key and address, start the import
//   POST { action: 'sync', tenant_id }            from the app: refresh now
//   POST /tagmango/h/<hook key>/<event>           TagMango webhooks (only with a Platform Integrations key; not used for pulling)
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2.49.4'

const BASE = 'https://api-prod-new.tagmango.com'
const RUN_MS = 45_000
const EVERY_MIN = 15
const PAGE = 100

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-secret',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
const fail = (message: string, status = 400) => json({ error: message }, status)

type P = Record<string, unknown>
type Sync = {
  phase?: 'mango' | 'tx' | 'free' | 'idle'
  page?: number
  /** refresh window start (ISO); none = everything (the import) */
  from?: string | null
  /** when this pass started (the next refresh starts a day before it) */
  pass_at?: string
  imported?: boolean
  last_done_at?: string
  locked_until?: string
  totals?: { tx?: number; free?: number }
  done?: { tx?: number; free?: number }
  stats?: { people: number; purchases: number; courses: number; skipped: number }
}
type Row = { id: string; tenant_id: string; config: Record<string, unknown> & { sync?: Sync }; is_enabled: boolean }

const hostOf = (row: Row) =>
  String(row.config.whitelabel_host ?? '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '').toLowerCase()

async function tm(row: Row, method: 'GET' | 'POST', path: string, body?: unknown) {
  const key = String(row.config.api_key ?? '').trim().replace(/^Bearer\s+/i, '')
  const host = hostOf(row)
  if (!key) throw new Error('The TagMango API key is missing (System Connections → TagMango).')
  if (!host) throw new Error('The TagMango dashboard address is missing (System Connections → TagMango).')
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { Authorization: `Bearer ${key}`, 'x-whitelabel-host': host, 'x-timezone-offset': '330', accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  const d = (await res.json().catch(() => ({}))) as P
  if (res.status === 401) throw new Error('TagMango refused the API key (check it in System Connections → TagMango).')
  if (res.status === 403) throw new Error(`TagMango refused: ${String(d.message ?? 'this key or address isn’t allowed')}`)
  if (!res.ok || d.success === false) throw new Error(`TagMango: ${String(d.message ?? d.result ?? res.status)}`)
  return d.result as unknown
}

const save = (admin: SupabaseClient, row: Row, patch: Partial<Row['config']>, extra: P = {}) =>
  admin.from('integrations').update({ config: { ...row.config, ...patch }, ...extra }).eq('id', row.id)

/** one run (≤ 45 s): carries on the import / refresh where it stopped */
async function run(admin: SupabaseClient, row: Row, force = false) {
  const started = Date.now()
  const now = new Date()
  let s: Sync = { ...(row.config.sync ?? {}) }
  if (s.locked_until && Date.parse(s.locked_until) > Date.now()) return { busy: true }
  // nothing running: start the import (first time) or a refresh when due
  if (!s.phase || s.phase === 'idle') {
    const due = force || !s.imported || !s.last_done_at || Date.now() - Date.parse(s.last_done_at) >= EVERY_MIN * 60_000
    if (!due) return { idle: true }
    s = {
      ...s,
      phase: 'mango',
      page: 1,
      from: s.imported ? new Date(Date.parse(s.pass_at ?? s.last_done_at ?? now.toISOString()) - 86_400_000).toISOString() : null,
      pass_at: now.toISOString(),
      totals: {},
      done: {},
      stats: { people: 0, purchases: 0, courses: 0, skipped: 0 },
    }
  }
  s.locked_until = new Date(Date.now() + 60_000).toISOString()
  row.config.sync = s
  await save(admin, row, { sync: s })
  const add = (r: P) => {
    s.stats = s.stats ?? { people: 0, purchases: 0, courses: 0, skipped: 0 }
    s.stats.people += Number(r.new_people ?? 0)
    s.stats.purchases += Number(r.new_purchases ?? 0)
    s.stats.courses += Number(r.new_courses ?? 0)
    s.stats.skipped += Number(r.skipped ?? 0)
  }
  const importRows = async (kind: string, rows: unknown[]) => {
    if (!rows.length) return
    const { data, error } = await admin.rpc('tagmango_import', { p_tenant: row.tenant_id, p_kind: kind, p_rows: rows })
    if (error) throw new Error(`Saving: ${error.message}`)
    add((data ?? {}) as P)
  }
  try {
    while (Date.now() - started < RUN_MS) {
      if (s.phase === 'mango') {
        // every course (mango), on one page
        const list = (await tm(row, 'GET', '/api/v1/external/mangos?limit=1000&page=1')) as P[]
        await importRows('mango', Array.isArray(list) ? list : [])
        s.phase = 'tx'
        s.page = 1
      } else if (s.phase === 'tx') {
        const body: P = { page: s.page ?? 1, limit: PAGE }
        if (s.from) Object.assign(body, { startDate: s.from, endDate: now.toISOString() })
        const r = (await tm(row, 'POST', '/api/v1/external/transactions', body)) as { data?: P[]; total?: number; hasNext?: boolean }
        const data = r?.data ?? []
        if ((s.page ?? 1) === 1 && r?.total != null) s.totals = { ...s.totals, tx: Number(r.total) }
        await importRows('tx', data)
        s.done = { ...s.done, tx: (s.done?.tx ?? 0) + data.length }
        if (!r?.hasNext || !data.length) {
          s.phase = 'free'
          s.page = 1
        } else s.page = (s.page ?? 1) + 1
      } else if (s.phase === 'free') {
        const q = new URLSearchParams({ page: String(s.page ?? 1), limit: String(PAGE) })
        // TagMango allows at most 366 days in one window
        if (s.from) {
          q.set('signedUpAfter', s.from)
          q.set('signedUpBefore', now.toISOString())
        }
        const r = (await tm(row, 'GET', `/api/v1/external/subscribers/free?${q}`)) as { data?: P[]; total?: number }
        const data = r?.data ?? []
        if ((s.page ?? 1) === 1 && r?.total != null) s.totals = { ...s.totals, free: Number(r.total) }
        await importRows('free', data)
        s.done = { ...s.done, free: (s.done?.free ?? 0) + data.length }
        if (data.length < PAGE) {
          // pass finished
          const first = !s.imported
          const st = s.stats ?? { people: 0, purchases: 0, courses: 0, skipped: 0 }
          await admin.from('tagmango_events').insert({
            tenant_id: row.tenant_id,
            integration_id: row.id,
            event: first ? 'import' : 'sync',
            status: 'ok',
            result: `${first ? 'Import finished' : 'Refreshed'}: ${s.done?.tx ?? 0} transactions and ${s.done?.free ?? 0} sign-ups read · ${st.people} new people · ${st.purchases} new purchases · ${st.courses} new courses${st.skipped ? ` · ${st.skipped} skipped (no phone)` : ''}`,
            amount: null,
            payload: { totals: s.totals, done: s.done, stats: st, from: s.from ?? null },
          })
          s = { ...s, phase: 'idle', page: 1, imported: true, last_done_at: new Date().toISOString() }
          break
        }
        s.page = (s.page ?? 1) + 1
      } else break
      // progress after each page, so the next run carries on
      row.config.sync = s
      await save(admin, row, { sync: s, last_sync_at: new Date().toISOString() })
    }
    s.locked_until = undefined
    row.config.sync = s
    await save(admin, row, { sync: s, last_sync_at: new Date().toISOString() }, { status: 'connected', last_error: null })
    return { ok: true, phase: s.phase, done: s.done, totals: s.totals }
  } catch (e) {
    const msg = (e as Error).message.slice(0, 400)
    s.locked_until = undefined
    row.config.sync = s
    await save(admin, row, { sync: s }, { status: 'error', last_error: msg })
    await admin.from('tagmango_events').insert({ tenant_id: row.tenant_id, integration_id: row.id, event: s.imported ? 'sync' : 'import', status: 'error', result: msg, payload: { phase: s.phase, page: s.page } })
    return { error: msg }
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return fail('Use POST', 405)
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })
  const url = new URL(req.url)

  // ---- TagMango webhooks (kept for Platform Integrations keys) ----
  const seg = url.pathname.split('/').filter(Boolean)
  const at = seg.indexOf('h')
  if (at >= 0 && seg[at + 1]) {
    const { data: row } = await admin.from('integrations').select('id, tenant_id').eq('provider', 'tagmango').eq('config->>hook_key', seg[at + 1]).maybeSingle()
    if (!row) return json({ ok: false }, 404)
    const p = (await req.json().catch(() => ({}))) as P
    await admin.from('tagmango_events').insert({ tenant_id: row.tenant_id, integration_id: row.id, event: seg[at + 2] ?? 'webhook', status: 'skipped', result: 'Received; students and purchases come from the 15-minute sync.', payload: p })
    return json({ ok: true })
  }

  const b = (await req.json().catch(() => ({}))) as P

  // ---- every minute ----
  const cron = req.headers.get('x-cron-secret')
  if (cron) {
    const { data: secret } = await admin.rpc('workflow_cron_secret')
    if (!secret || cron !== secret) return fail('Not allowed', 401)
    const { data } = await admin.from('integrations').select('id, tenant_id, config, is_enabled').eq('provider', 'tagmango').eq('is_enabled', true)
    const out = []
    for (const r of (data ?? []) as Row[]) {
      if (!hostOf(r) || !r.config.api_key) continue
      out.push({ id: r.id, ...(await run(admin, r, b.force === true)) })
    }
    return json({ ok: true, runs: out })
  }

  // ---- from the app ----
  const asCaller = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } },
  })
  const { data: me } = await asCaller.auth.getUser()
  if (!me.user) return fail('Please log in again.', 401)

  // the connection, if the caller manages System Connections (row security decides)
  const mine = async (q: { id?: string; tenant?: string }) => {
    let sel = asCaller.from('integrations').select('id').eq('provider', 'tagmango')
    sel = q.id ? sel.eq('id', q.id) : sel.eq('tenant_id', q.tenant ?? '')
    const { data: ok } = await sel.maybeSingle()
    if (!ok) return null
    const { data } = await admin.from('integrations').select('id, tenant_id, config, is_enabled').eq('id', ok.id).single()
    return data as Row
  }

  if (b.action === 'test') {
    const row = await mine({ id: String(b.id ?? '') })
    if (!row) return fail('TagMango isn’t connected.', 404)
    try {
      const r = (await tm(row, 'GET', '/api/v1/external/courses?limit=1&page=1')) as { total?: number }
      // a new key / address: start over with the import
      const s: Sync = { ...(row.config.sync ?? {}), phase: 'idle', locked_until: undefined }
      row.config.sync = s
      await save(admin, row, { sync: s, checked_at: new Date().toISOString(), whitelabel_host: hostOf(row) }, { status: 'connected', last_error: null })
      // start straight away (in the background); the cron carries on every minute
      // deno-lint-ignore no-explicit-any
      ;(globalThis as any).EdgeRuntime?.waitUntil?.(run(admin, row, true))
      return json({ ok: true, courses: r?.total ?? null })
    } catch (e) {
      await admin.from('integrations').update({ status: 'error', last_error: (e as Error).message }).eq('id', row.id)
      return fail((e as Error).message)
    }
  }
  if (b.action === 'sync') {
    const row = await mine({ tenant: String(b.tenant_id ?? '') })
    if (!row) return fail('TagMango isn’t connected.', 404)
    if (!row.is_enabled) return fail('TagMango is paused in System Connections.')
    const r = await run(admin, row, true)
    if ('error' in r && r.error) return fail(String(r.error))
    return json(r)
  }
  return fail('Unknown action')
})
