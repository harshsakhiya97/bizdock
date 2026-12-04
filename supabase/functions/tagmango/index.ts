// tagmango: a workspace's TagMango (System Connections → TagMango: the API key + the dashboard address).
//
// TagMango's external API needs the key (Authorization: Bearer …) and the white-label dashboard address
// (x-whitelabel-host) on every call. BizDock pulls from it:
//   courses (mangoes)        → Masters → Courses (source TagMango)
//   transactions (paid)      → the person is a Student, with the purchase and its payment (refunds marked)
//   free sign-ups / no-pay   → the person is an Enquiry
//   access given by hand     → manualactive / manualexpired on the dashboard: a ₹0 course "Given on TagMango" (every 6 hours)
// First everything (the import), then every 15 minutes what changed in the last day. Each run is logged in
// tagmango_events (System Connections → TagMango → Logs). Rows are saved by public.tagmango_import (in the database).
//
//   POST { action: 'cron' } + x-cron-secret       every minute (pg_cron): runs the import / the 15-minute refresh when due
//   POST { action: 'test', id }                   from the app (System Connections): check the key and address, start the import
//   POST { action: 'sync', tenant_id }            from the app: refresh now
//   POST { action: 'push', purchase_id }          from the app: a course attached in the CRM (paid offline / Razorpay)
//                                                 is ordered on TagMango too (find / create the user, then an external
//                                                 subscription with transactionId crm-<purchase id>), so the student sees it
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

/** a call whose TagMango error code matters (e.g. ALREADY_SUBSCRIBED); returns the result (or the body when not wrapped) */
async function tmCall(row: Row, path: string, body: unknown) {
  const key = String(row.config.api_key ?? '').trim().replace(/^Bearer\s+/i, '')
  const host = hostOf(row)
  if (!key || !host) throw Object.assign(new Error('TagMango isn’t fully connected (API key and dashboard address).'), { code: 'NOT_CONNECTED' })
  const res = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'x-whitelabel-host': host, accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const d = (await res.json().catch(() => ({}))) as P
  if (!res.ok || d.success === false) {
    const code = String(d.errorCode ?? d.type ?? res.status)
    const msg = String(d.message ?? (typeof d.result === 'string' ? d.result : '') ?? '') || `error ${res.status}`
    throw Object.assign(new Error(`TagMango: ${msg}`), { code })
  }
  return (d.result && typeof d.result === 'object' ? d.result : d) as P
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

type Manual = { at?: string; queue?: { uid: string; c: P }[]; locked_until?: string; stats?: { people: number; purchases: number; courses: number } }
const MANUAL_EVERY_H = 6

/** access given by hand on the TagMango dashboard (manualactive / manualexpired): there's no payment order, so it's
 *  saved as a ₹0 course "Given on TagMango". The list of such people (all, cheap), then each one still missing a
 *  course in the CRM (their own subscriptions, a few per run). */
async function manualRun(admin: SupabaseClient, row: Row, force = false) {
  let m: Manual = { ...((row.config.manual as Manual | undefined) ?? {}) }
  if (m.locked_until && Date.parse(m.locked_until) > Date.now()) return { busy: true }
  if (!m.queue?.length) {
    if (!force && m.at && Date.now() - Date.parse(m.at) < MANUAL_EVERY_H * 3_600_000) return { idle: true }
    let creator = String(row.config.creator_id ?? '')
    if (!creator) {
      const list = (await tm(row, 'GET', '/api/v1/external/mangos?limit=1&page=1')) as P[]
      creator = String((Array.isArray(list) ? list[0]?.creator : '') ?? '')
      if (!creator) return { error: 'TagMango creator id not found' }
      row.config.creator_id = creator
    }
    const people = (await tm(row, 'GET', `/api/v1/external/subscriptions/subscribers-by-creator/${creator}?statuses=manualactive,manualexpired`)) as P[]
    const list = Array.isArray(people) ? people : []
    const pairs = list.flatMap((p) => ((p.subscribedMangoes ?? []) as string[]).map((mango) => ({ uid: String(p._id), mango })))
    const { data: missing, error } = await admin.rpc('tagmango_manual_missing', { p_tenant: row.tenant_id, p_pairs: pairs })
    if (error) return { error: error.message }
    const need = new Set((missing ?? []) as string[])
    m = {
      ...m,
      queue: list
        .filter((p) => need.has(String(p._id)))
        .map((p) => ({ uid: String(p._id), c: { _id: p._id, name: p.name, email: p.email, phone: p.phone, dialCode: p.dialCode, country: p.country } })),
      stats: { people: 0, purchases: 0, courses: 0 },
    }
  }
  const started = Date.now()
  m.locked_until = new Date(Date.now() + 60_000).toISOString()
  await save(admin, row, { manual: m, creator_id: row.config.creator_id })
  let err: string | null = null
  try {
    while ((m.queue ?? []).length && Date.now() - started < 35_000) {
      const q = m.queue![0]
      const subs = (await tm(row, 'GET', `/api/v1/external/subscriptions/${q.uid}?statuses=manualactive,manualexpired&limit=100&page=1`)) as P[]
      const rows = (Array.isArray(subs) ? subs : [])
        .filter((x) => x.mango && (x.status === 'manualactive' || x.status === 'manualexpired'))
        .map((x) => ({
          customer: q.c,
          mango_id: (x.mango as P)._id,
          mango_title: (x.mango as P).title,
          status: x.status,
          at: x.subscribedAt ?? x.createdAt ?? null,
          expired_at: x.expiredAt ?? null,
        }))
      if (rows.length) {
        const { data, error } = await admin.rpc('tagmango_import', { p_tenant: row.tenant_id, p_kind: 'manual', p_rows: rows })
        if (error) throw new Error(`Saving: ${error.message}`)
        const r = (data ?? {}) as P
        m.stats = {
          people: (m.stats?.people ?? 0) + Number(r.new_people ?? 0),
          purchases: (m.stats?.purchases ?? 0) + Number(r.new_purchases ?? 0),
          courses: (m.stats?.courses ?? 0) + Number(r.new_courses ?? 0),
        }
      }
      m.queue!.shift()
    }
    if (!(m.queue ?? []).length) {
      m.at = new Date().toISOString()
      const st = m.stats ?? { people: 0, purchases: 0, courses: 0 }
      await admin.from('tagmango_events').insert({
        tenant_id: row.tenant_id,
        integration_id: row.id,
        event: 'manual',
        status: 'ok',
        result: `Access given on the dashboard: ${st.purchases} courses added as “Given on TagMango” (₹0) · ${st.people} new people`,
        payload: { stats: st },
      })
    }
  } catch (e) {
    err = (e as Error).message.slice(0, 400)
    await admin.from('tagmango_events').insert({ tenant_id: row.tenant_id, integration_id: row.id, event: 'manual', status: 'error', result: err, payload: { left: (m.queue ?? []).length } })
  }
  m.locked_until = undefined
  await save(admin, row, { manual: m, creator_id: row.config.creator_id })
  return err ? { error: err } : { done: !(m.queue ?? []).length, left: (m.queue ?? []).length }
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
      const res = await run(admin, r, b.force === true)
      // nothing else to do this minute: the hand-given accesses (every 6 hours, a few people per run)
      const manual = 'idle' in res ? await manualRun(admin, r, b.manual === true) : undefined
      // courses given by a subscription (₹0 purchases): order them on TagMango, a few a minute
      let given = 0
      if ('idle' in res) {
        const { data: todo } = await admin
          .from('subscription_grants')
          .select('purchase_id, purchases!inner(tm_status, total_amount)')
          .eq('tenant_id', r.tenant_id)
          .is('purchases.tm_status', null)
          .limit(10)
        for (const g of (todo ?? []) as { purchase_id: string | null }[]) if (g.purchase_id && !(await pushPurchase(admin, g.purchase_id)).error) given++
      }
      out.push({ id: r.id, ...res, ...(manual ? { manual } : {}), ...(given ? { given } : {}) })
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
  if (b.action === 'push') {
    const pid = String(b.purchase_id ?? '')
    // only someone who can see this purchase (row security) may send it
    const { data: seen } = await asCaller.from('purchases').select('id').eq('id', pid).maybeSingle()
    if (!seen) return fail('Purchase not found.', 404)
    const r = await pushPurchase(admin, pid)
    return r.error ? fail(String(r.error)) : json(r)
  }
  return fail('Unknown action')
})

/** order a CRM purchase on TagMango (the student's account, then the course); marks the purchase sent / failed */
// deno-lint-ignore no-explicit-any
async function pushPurchase(admin: any, pid: string): Promise<P> {
  const { data: pu } = await admin
    .from('purchases')
    .select('id, tenant_id, name, total_amount, paid_amount, tm_status, leads(first_name, last_name, phone, email), products(external_ref, source)')
    .eq('id', pid)
    .single()
  const p = pu as unknown as { id: string; tenant_id: string; name: string; total_amount: number; paid_amount: number; tm_status: string | null; leads: { first_name: string; last_name: string | null; phone: string | null; email: string | null } | null; products: { external_ref: string | null; source: string | null } | null }
  if (p.tm_status === 'sent') return { ok: true, already: true } as P
  const mango = p.products?.source === 'tagmango' ? p.products.external_ref : null
  if (!mango) return { error: 'This course isn’t a TagMango course, so it can’t be ordered on TagMango.' } as P
  const { data: r0 } = await admin.from('integrations').select('id, tenant_id, config, is_enabled').eq('tenant_id', p.tenant_id).eq('provider', 'tagmango').maybeSingle()
  const row = r0 as Row | null
  if (!row || !row.is_enabled) return { error: 'TagMango isn’t connected (System Connections → TagMango).' } as P
  const mark = (patch: P) => admin.from('purchases').update({ ...patch, tm_pushed_at: new Date().toISOString() }).eq('id', p.id)
  await mark({ tm_status: 'sending', tm_error: null })
  const log = (status: string, result: string, payload: P) =>
    admin.from('tagmango_events').insert({ tenant_id: row.tenant_id, integration_id: row.id, event: 'order', status, result, payload })
  try {
    const l = p.leads
    let digits = String(l?.phone ?? '').replace(/\D/g, '')
    if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2)
    if (!digits && !l?.email) throw Object.assign(new Error('The lead has no phone or email, which TagMango needs.'), { code: 'NO_CONTACT' })
    const user = await tmCall(row, '/api/v1/external/users', {
      name: [l?.first_name, l?.last_name].filter(Boolean).join(' ') || 'Student',
      ...(l?.email ? { email: l.email } : {}),
      ...(digits ? { phone: Number(digits.slice(-10)) } : {}),
      country: 'IN',
    })
    const userId = String(user._id ?? user.id ?? '')
    if (!userId) throw new Error('TagMango didn’t return the user.')
    let sub: P = {}
    let note = ''
    try {
      sub = await tmCall(row, '/api/v1/external/subscriptions', {
        userId,
        mangoId: mango,
        amount: Math.max(0, Number(p.total_amount) || 0),
        currency: 'INR',
        transactionId: `crm-${p.id}`,
        customFields: { crm_purchase_id: p.id },
      })
    } catch (e) {
      const code = (e as { code?: string }).code
      // already has the course / this order was sent before: nothing more to do on TagMango
      if (code === 'ALREADY_SUBSCRIBED' || code === 'DUPLICATE_TRANSACTION') note = (e as Error).message
      else throw e
    }
    const order = (sub.order ?? {}) as P
    await mark({ tm_status: 'sent', tm_error: note || null, tm_user_id: userId, tm_subscription_id: sub._id ? String(sub._id) : null, tm_order_id: order._id ? String(order._id) : null })
    await log('ok', note || `Ordered on TagMango: ${p.name}`, { purchase_id: p.id, user_id: userId, subscription: sub._id ?? null })
    return { ok: true, note: note || null } as P
  } catch (e) {
    const msg = (e as Error).message.slice(0, 400)
    const code = (e as { code?: string }).code
    const why = code === 'USER_ADD_CUSTOMERS_ENTITLEMENT_REQUIRED' ? 'TagMango’s plan doesn’t allow adding customers through the API. Add this order in the TagMango dashboard; the sync links it here.' : msg
    await mark({ tm_status: 'failed', tm_error: why })
    await log('error', why, { purchase_id: p.id, code: code ?? null })
    return { error: why } as P
  }
}
