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
//   fx: dollar / euro orders take TagMango's own rupee amount and rate (fxRun)
//   coupons: ₹0 orders (100% coupon) every 6 hours from each student's subscriptions (couponRun), and free services
//            everyone gets with a purchase (Community) and revoked access (Revoked on the purchase) from the same subscriber list
//   courses: with the services on every sync pass (/external/courses → tm_courses + tm_course_services)
//   POST /tagmango/h/<hook key>/<event>           TagMango webhooks (Platform Integrations): each event, as it happens, starts
//                                                 the workflows with a TagMango trigger for it (Workflows → TagMango); the person
//                                                 is found by phone / email, else added as an enquiry. Students and purchases
//                                                 still come from the 15-minute sync.
//   cron also: Batches → Upload on TagMango (batchRun): each session's Zoom recording → a chapter "Day N" on the course
//   POST { action: 'register', id }               from the app: ask TagMango to send its events here (the Platform
//                                                 Integrations key, TagMango → Automation → Platform Integrations)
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

async function tm(row: Row, method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown) {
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

/** what the person / instant events change on the connection meanwhile: always taken from the saved row (a sync run
 *  that started earlier must not put back older keys or drop the instant-events sign-up) */
const KEEP = ['api_key', 'pi_key', 'whitelabel_host', 'hook_key', 'webhooks', 'hooks_at', 'hooks_error', 'last_event_at']
const save = async (admin: SupabaseClient, row: Row, patch: Partial<Row['config']>, extra: P = {}) => {
  const { data: fresh } = await admin.from('integrations').select('config').eq('id', row.id).maybeSingle()
  const now = (fresh?.config ?? {}) as P
  const kept = Object.fromEntries(KEEP.filter((k) => k in now).map((k) => [k, now[k]]))
  return admin.from('integrations').update({ config: { ...row.config, ...patch, ...kept }, ...extra }).eq('id', row.id)
}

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
        // each service's details for Courses → Services (type, hidden, links); cover / prices come when one is opened
        if (Array.isArray(list) && list.length) {
          const { error: me1 } = await admin.rpc('tagmango_services_meta', { p_tenant: row.tenant_id, p_rows: list })
          if (me1) throw new Error(`Saving services: ${me1.message}`)
        }
        // the courses (content) and the services that open each one: after the services, so the links find them
        for (let pg = 1; pg <= 20; pg++) {
          const r = (await tm(row, 'GET', `/api/v1/external/courses?limit=100&page=${pg}`)) as { data?: P[]; total?: number } | P[]
          const data = Array.isArray(r) ? r : (r?.data ?? [])
          if (data.length) {
            const { error } = await admin.rpc('tagmango_courses_import', { p_tenant: row.tenant_id, p_rows: data })
            if (error) throw new Error(`Saving courses: ${error.message}`)
          }
          if (data.length < 100) break
        }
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

/** dollar / euro orders: TagMango's own rupee amount and exchange rate (from the student's subscriptions → orders),
 *  in place of our day-rate conversion. A few students per run until none are left; new ones as they come. */
async function fxRun(admin: SupabaseClient, row: Row) {
  const { data: todo, error } = await admin.rpc('tagmango_fx_todo', { p_tenant: row.tenant_id, p_limit: 15 })
  if (error) return { error: error.message }
  const list = (todo ?? []) as { uid: string; order_ids: string[] }[]
  if (!list.length) return { idle: true }
  const started = Date.now()
  let set = 0
  for (let i = 0; i < list.length && Date.now() - started < 20_000; i += 5) {
    const batch = list.slice(i, i + 5)
    const got = await Promise.all(
      batch.map((t) =>
        tm(row, 'GET', `/api/v1/external/subscriptions/${t.uid}?statuses=active,expired,manualactive,manualexpired,cancelled&limit=100&page=1`).then(
          (x) => (Array.isArray(x) ? (x as P[]) : []),
          () => [] as P[],
        ),
      ),
    )
    const want = new Set(batch.flatMap((t) => t.order_ids))
    const rows = got
      .flat()
      .flatMap((sub) => ((sub.orders ?? []) as P[]))
      .filter((o) => want.has(String(o._id)))
      .map((o) => {
        const inr = (o.inr ?? {}) as P
        return {
          order_id: String(o._id),
          rate: o.exchangeRate ?? null,
          inr_total: inr.afterConvenienceAmount ?? inr.afterGstAmount ?? null,
          inr_gst: inr.gstAmount ?? null,
        }
      })
    const { data: n, error: e } = await admin.rpc('tagmango_fx_set', { p_tenant: row.tenant_id, p_rows: rows, p_checked: [...want] })
    if (e) return { error: e.message }
    set += Number(n ?? 0)
  }
  return { set }
}

type Coupon = { at?: string; queue?: string[]; locked_until?: string; stats?: { people: number; purchases: number } }
const COUPON_EVERY_H = 6

/** ₹0 orders (100% coupon): TagMango's transactions list leaves them out. Every 6 hours: everyone subscribed (one call),
 *  the people still missing a paid service in the CRM, then each one's own subscriptions (a few at a time per run);
 *  a completed ₹0 order is saved as a ₹0 purchase "Coupon (100% off)". */
async function couponRun(admin: SupabaseClient, row: Row, force = false) {
  let c: Coupon = { ...((row.config.coupon as Coupon | undefined) ?? {}) }
  if (c.locked_until && Date.parse(c.locked_until) > Date.now()) return { busy: true }
  const creator = String(row.config.creator_id ?? '')
  if (!creator) return { idle: true }
  if (!c.queue?.length) {
    if (!force && c.at && Date.now() - Date.parse(c.at) < COUPON_EVERY_H * 3_600_000) return { idle: true }
    const people = (await tm(row, 'GET', `/api/v1/external/subscriptions/subscribers-by-creator/${creator}?statuses=active,expired,manualactive,manualexpired`)) as P[]
    const list = Array.isArray(people) ? people : []
    const pairs = list.flatMap((p) => ((p.subscribedMangoes ?? []) as string[]).map((mango) => ({ uid: String(p._id), mango })))
    // services taken away on TagMango: marked Revoked on the CRM purchase (cleared if access comes back)
    if (list.length) {
      const has = list.flatMap((p) => ((p.subscribedMangoes ?? []) as string[]).map((mango) => ({ uid: String(p._id), ph: p.phone ?? null, em: p.email ?? null, mango })))
      const { error: re } = await admin.rpc('tagmango_mark_revoked', { p_tenant: row.tenant_id, p_pairs: has, p_at: new Date().toISOString() })
      if (re) return { error: re.message }
    }
    // free services everyone gets with a purchase (Community, ₹0, no order): straight from this list
    const { data: freeRows } = await admin.from('products').select('external_ref, name').eq('tenant_id', row.tenant_id).eq('source', 'tagmango').eq('price', 0)
    const free = new Map(((freeRows ?? []) as { external_ref: string; name: string }[]).map((p) => [p.external_ref, p.name.trim()]))
    const freePairs = pairs.filter((x) => free.has(x.mango))
    if (freePairs.length) {
      const { data: need } = await admin.rpc('tagmango_manual_missing', { p_tenant: row.tenant_id, p_pairs: freePairs })
      const who = new Set(((need ?? []) as string[]).map(String))
      const byId = new Map(list.map((p) => [String(p._id), p]))
      const rows = freePairs
        .filter((x) => who.has(x.uid))
        .map((x) => {
          const { subscribedMangoes: _s, ...customer } = byId.get(x.uid) ?? {}
          return { customer, mango_id: x.mango, mango_title: free.get(x.mango) }
        })
      for (let i = 0; i < rows.length; i += 1000) {
        const { error: fe } = await admin.rpc('tagmango_import_free_services', { p_tenant: row.tenant_id, p_rows: rows.slice(i, i + 1000) })
        if (fe) return { error: fe.message }
      }
    }
    const { data: missing, error } = await admin.rpc('tagmango_coupon_missing', { p_tenant: row.tenant_id, p_pairs: pairs })
    if (error) return { error: error.message }
    c = { ...c, queue: ((missing ?? []) as string[]).map(String), stats: { people: 0, purchases: 0 } }
    if (!c.queue?.length) {
      c.at = new Date().toISOString()
      await save(admin, row, { coupon: c })
      return { idle: true }
    }
  }
  const started = Date.now()
  c.locked_until = new Date(Date.now() + 60_000).toISOString()
  await save(admin, row, { coupon: c })
  let err: string | null = null
  try {
    while ((c.queue ?? []).length && Date.now() - started < 30_000) {
      const batch = c.queue!.slice(0, 5)
      const got = await Promise.all(
        batch.map((uid) => tm(row, 'GET', `/api/v1/external/subscriptions/${uid}?statuses=active,expired&limit=100&page=1`).then((x) => (Array.isArray(x) ? (x as P[]) : []))),
      )
      const rows = got.flat().flatMap((x) => {
        const mango = x.mango as P | undefined
        if (!mango?._id) return []
        return ((x.orders ?? []) as P[])
          .filter((o) => o.status === 'completed' && Number(o.amount ?? 0) === 0 && o._id)
          .map((o) => ({
            customer: x.fan,
            mango_id: mango._id,
            mango_title: mango.title,
            order_id: o._id,
            coupon: o.coupon ?? null,
            discount: o.discount ?? null,
            at: o.orderCompletedAt ?? o.createdAt ?? null,
          }))
      })
      if (rows.length) {
        const { data, error } = await admin.rpc('tagmango_import_coupon', { p_tenant: row.tenant_id, p_rows: rows })
        if (error) throw new Error(`Saving: ${error.message}`)
        const r = (data ?? {}) as P
        c.stats = { people: (c.stats?.people ?? 0) + Number(r.new_people ?? 0), purchases: (c.stats?.purchases ?? 0) + Number(r.new_purchases ?? 0) }
      }
      c.queue!.splice(0, batch.length)
    }
    if (!(c.queue ?? []).length) {
      c.at = new Date().toISOString()
      const st = c.stats ?? { people: 0, purchases: 0 }
      if (st.purchases || st.people)
        await admin.from('tagmango_events').insert({
          tenant_id: row.tenant_id,
          integration_id: row.id,
          event: 'coupon',
          status: 'ok',
          result: `₹0 coupon orders: ${st.purchases} courses added (Coupon 100% off) · ${st.people} new people`,
          payload: { stats: st },
        })
    }
  } catch (e) {
    err = (e as Error).message.slice(0, 400)
    await admin.from('tagmango_events').insert({ tenant_id: row.tenant_id, integration_id: row.id, event: 'coupon', status: 'error', result: err, payload: { left: (c.queue ?? []).length } })
  }
  c.locked_until = undefined
  await save(admin, row, { coupon: c })
  return err ? { error: err } : { done: !(c.queue ?? []).length, left: (c.queue ?? []).length }
}

// ---------------- TagMango webhooks (Platform Integrations) → Workflows ----------------
const FN_URL = `${Deno.env.get('SUPABASE_URL')}/functions/v1/tagmango`
/** the events BizDock asks TagMango for */
const HOOK_EVENTS = [
  'order.created.all',
  'order.recurring.created',
  'order.refund.initiated',
  'user.signup',
  'account.free-mango-subscribed',
  'lead.capture',
  'course.progress',
  'course.completed.all',
  'webinar.attended',
  'subscription.expired',
]
const sv = (v: unknown) => (v == null || v === '' ? null : String(v).trim() || null)
/** first non-empty of these fields (TagMango's payloads differ a little per event; data.* too) */
function pickP(p: P, ...keys: string[]) {
  for (const root of [p, (p.data ?? {}) as P]) {
    for (const k of keys) {
      const v = k.split('.').reduce<unknown>((o, x) => (o && typeof o === 'object' ? (o as P)[x] : undefined), root)
      // a value, not an object (e.g. "course" is the name on course events, an object elsewhere)
      if (v && typeof v === 'object') continue
      if (sv(v)) return sv(v)
    }
  }
  return null
}
/** India: the 10-digit number; elsewhere "+<code> <number>" */
function hookPhone(p: P) {
  const digits = String(pickP(p, 'phone', 'subscriberPhone', 'user.phone', 'fan.phone', 'mobile', 'phoneNumber') ?? '').replace(/\D/g, '')
  if (!digits) return null
  const dial = String(pickP(p, 'dialCode', 'countryCode', 'user.dialCode', 'fan.dialCode') ?? '+91').replace(/\D/g, '') || '91'
  if (dial === '91') return digits.length > 10 ? digits.slice(-10) : digits
  return `+${dial} ${digits}`
}
/** TagMango's event (+ the order's status) → the workflow trigger's event */
function tmEventOf(ev: string, p: P): string | null {
  if (ev.startsWith('order.created')) {
    const st = (pickP(p, 'status', 'orderStatus', 'paymentStatus') ?? (ev === 'order.created.completed' ? 'completed' : '')).toLowerCase()
    if (/complet|success|paid|captur/.test(st)) return 'order_completed'
    if (/fail/.test(st)) return 'order_failed'
    return 'order_initiated'
  }
  return (
    {
      'order.recurring.created': 'recurring',
      'order.refund.initiated': 'refund',
      'user.signup': 'user_signup',
      'account.free-mango-subscribed': 'free_signup',
      'lead.capture': 'lead_capture',
      'course.progress': 'course_progress',
      'course.completed.all': 'course_completed',
      'course.completed': 'course_completed',
      'webinar.attended': 'webinar_attended',
      'subscription.expired': 'subscription_expired',
    } as Record<string, string>
  )[ev] ?? null
}

/** the person of a TagMango event: same last 10 digits, else same email; else added as an enquiry */
async function hookLead(admin: SupabaseClient, tenant: string, p: P): Promise<{ id: string | null; created?: boolean; why?: string }> {
  const phone = hookPhone(p)
  const email = pickP(p, 'email', 'subscriberEmail', 'user.email', 'fan.email')?.toLowerCase() ?? null
  if (phone) {
    const last = phone.replace(/\D/g, '').slice(-10)
    const { data } = await admin.from('leads').select('id, phone').eq('tenant_id', tenant).ilike('phone', `%${last.slice(-5)}`).limit(50)
    const hit = ((data ?? []) as { id: string; phone: string }[]).find((l) => String(l.phone ?? '').replace(/\D/g, '').endsWith(last))
    if (hit) return { id: hit.id }
  }
  if (email) {
    const { data } = await admin.from('leads').select('id').eq('tenant_id', tenant).ilike('email', email).limit(1)
    if (data?.[0]) return { id: (data[0] as { id: string }).id }
  }
  if (!phone) return { id: null, why: 'No phone number in the event.' }
  const { data: biz } = await admin.from('businesses').select('id').eq('tenant_id', tenant).eq('is_active', true).order('sort_order').limit(1)
  if (!biz?.length) return { id: null, why: 'No business to add the enquiry to.' }
  const { data: src } = await admin.from('lead_sources').select('id').eq('tenant_id', tenant).eq('name', 'TagMango').maybeSingle()
  const name = pickP(p, 'name', 'subscriberName', 'user.name', 'fan.name', 'fullName') ?? email?.split('@')[0] ?? 'TagMango'
  const [first, ...rest] = name.split(/\s+/)
  const { data: ins, error } = await admin
    .from('leads')
    .insert({
      tenant_id: tenant,
      business_id: (biz[0] as { id: string }).id,
      first_name: first.slice(0, 80),
      last_name: rest.join(' ').slice(0, 80) || null,
      phone,
      email,
      source_id: (src as { id: string } | null)?.id ?? null,
      tags: ['TagMango'],
    })
    .select('id')
    .single()
  if (error) return { id: null, why: `Adding the enquiry: ${error.message}` }
  await admin.from('lead_activities').insert({ tenant_id: tenant, lead_id: ins.id, kind: 'created', note: 'Added from TagMango (webhook)' })
  return { id: ins.id as string, created: true }
}

/** one TagMango event → its workflows; the log row for tagmango_events */
async function onHook(admin: SupabaseClient, row: Row, ev: string, p: P) {
  const course = pickP(p, 'mangoName', 'mango.title', 'mango.name', 'courseName', 'course.title', 'course.name', 'course', 'productName', 'serviceName', 'title')
  const mango = pickP(p, 'mangoId', 'mango._id', 'mango.id', 'mango', 'courseId', 'course._id', 'serviceId')
  const amount = Number(pickP(p, 'amount', 'orderAmount', 'totalAmount', 'price') ?? NaN)
  const status = pickP(p, 'status', 'orderStatus', 'paymentStatus')
  const base = {
    event: ev,
    name: pickP(p, 'name', 'subscriberName', 'user.name', 'fan.name', 'fullName'),
    email: pickP(p, 'email', 'subscriberEmail', 'user.email', 'fan.email'),
    phone: hookPhone(p),
    course,
    order_id: pickP(p, 'orderId', 'order._id', 'order.id', '_id'),
    order_status: status,
    amount: Number.isFinite(amount) ? amount : null,
  }
  const tmEvent = tmEventOf(ev, p)
  // the same event twice (TagMango retries, or signed up twice): once only
  const { data: recent } = await admin
    .from('tagmango_events')
    .select('payload')
    .eq('integration_id', row.id)
    .eq('event', ev)
    .gte('received_at', new Date(Date.now() - 10 * 60_000).toISOString())
    .limit(50)
  if (((recent ?? []) as { payload: P }[]).some((x) => JSON.stringify(x.payload) === JSON.stringify(p))) return { ...base, status: 'skipped', result: 'The same event again (already handled).' }
  if (!tmEvent) return { ...base, status: 'skipped', result: `Not a TagMango event BizDock uses (${ev}).` }
  if (!row.is_enabled) return { ...base, status: 'skipped', result: 'TagMango is paused in System Connections.' }
  try {
    const who = await hookLead(admin, row.tenant_id, p)
    if (!who.id) return { ...base, status: 'skipped', result: who.why ?? 'No person in the event.' }
    // what the workflow's steps can use: {{tm_course}}, {{tm_amount}} …
    const vars: Record<string, string> = {
      tm_event: tmEvent,
      // an order's status for a Switch on "TagMango order": started / paid / failed
      tm_order: tmEvent === 'order_completed' ? 'paid' : tmEvent === 'order_failed' ? 'failed' : tmEvent === 'order_initiated' ? 'started' : '',
      tm_course: course ?? '',
      tm_amount: Number.isFinite(amount) ? String(amount) : '',
      tm_order_id: base.order_id ?? '',
      tm_status: status ?? '',
      tm_progress: pickP(p, 'progress', 'percentage', 'completionPercentage') ?? '',
      tm_webinar: pickP(p, 'webinarName', 'webinar.title', 'webinar.name') ?? '',
    }
    const { data: n, error } = await admin.rpc('tagmango_start_workflows', { p_tenant: row.tenant_id, p_event: tmEvent, p_lead: who.id, p_mango: mango, p_course: course, p_payload: vars })
    if (error) throw new Error(error.message)
    await admin.from('integrations').update({ config: { ...row.config, last_event_at: new Date().toISOString() } }).eq('id', row.id)
    return { ...base, lead_id: who.id, status: 'ok', result: `${tmEvent}${who.created ? ' · added as an enquiry' : ''} · ${n ?? 0} workflow${n === 1 ? '' : 's'} started` }
  } catch (e) {
    return { ...base, status: 'error', result: (e as Error).message.slice(0, 500) }
  }
}

/** ask TagMango to send its events to this workspace's address (once per event) */
async function registerHooks(admin: SupabaseClient, row: Row) {
  const key = String(row.config.pi_key ?? row.config.api_key ?? '').trim()
  if (!key) throw new Error('Paste the Platform Integrations key first (TagMango → Automation → Platform Integrations).')
  const hook = String(row.config.hook_key ?? '') || crypto.randomUUID().replace(/-/g, '')
  const done = (row.config.webhooks ?? {}) as Record<string, string>
  const out: Record<string, string> = { ...done }
  const errors: string[] = []
  for (const ev of HOOK_EVENTS) {
    if (done[ev] && !done[ev].startsWith('error')) continue
    const res = await fetch(`${BASE}/api/v1/integration/webhook/webhook`, {
      method: 'POST',
      headers: { accept: 'application/json', 'Content-Type': 'application/json', 'x-api-key': key },
      body: JSON.stringify({ hookUrl: `${FN_URL}/h/${hook}/${ev}`, event: ev }),
    })
    const body = (await res.json().catch(() => ({}))) as P
    if (res.ok) out[ev] = String((body.result as P | undefined)?.data ?? 'ok')
    else {
      // TagMango answers 500 (not 401) when it doesn't know the key
      const msg = res.status === 500 || res.status === 401 ? 'TagMango didn’t accept the key. Copy the Platform Integrations key again (TagMango → Automation → Platform Integrations).' : `${res.status} ${String(body.message ?? '')}`.trim()
      out[ev] = `error: ${msg}`
      errors.push(msg)
    }
  }
  const ok = HOOK_EVENTS.filter((e) => out[e] && !out[e].startsWith('error')).length
  const { data: fresh } = await admin.from('integrations').select('config').eq('id', row.id).single()
  await admin
    .from('integrations')
    .update({ config: { ...((fresh?.config as P) ?? row.config), hook_key: hook, webhooks: out, hooks_at: new Date().toISOString(), hooks_error: errors.length ? [...new Set(errors)].join(' | ').slice(0, 500) : null } })
    .eq('id', row.id)
  return { ok, total: HOOK_EVENTS.length, errors: [...new Set(errors)] }
}


// ---------------- Batches → Upload on TagMango ----------------
// After each session of a batch (webinars.is_batch, tagmango_upload, tagmango_course_id), its Zoom recording becomes a
// chapter named by tagmango_prefix ({N} = day number, default "Day {N}") on the TagMango course: in a new section of that name (tagmango_mode 'section') or in the
// section named tagmango_section (mode 'chapter', made when the course doesn't have it). Day N counts the sessions that
// happened (had a recording). Chapters are free. A split recording: "Day N – Part 1 / Part 2". A course that drips by date /
// enrolment gets the new section in its schedule. Each part is a row in batch_tm_uploads; a few parts a minute.
type BatchW = {
  id: string
  tenant_id: string
  title: string
  tagmango_course_id: string | null
  tagmango_mode: string | null
  tagmango_section: string | null
  tagmango_prefix: string | null
  created_at: string
}
type BatchE = { id: string; event_date: string; end_time: string | null; start_time: string }
type Rec = { id: string; recorded_at: string | null; video_path: string | null; zoom_files: unknown }

const TM_PARTS_PER_RUN = 3

async function tmLink(admin: SupabaseClient, recId: string): Promise<{ url: string | null; error?: string }> {
  const { data: secret } = await admin.rpc('workflow_cron_secret')
  const res = await fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/zoom`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-cron-secret': String(secret ?? ''), Authorization: `Bearer ${Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')}` },
    body: JSON.stringify({ action: 'tm_link', id: recId }),
  })
  const d = (await res.json().catch(() => ({}))) as { url?: string | null; error?: string }
  return { url: d.url ?? null, error: d.error }
}

/** the course's sections now, and its drip (to add a new section to a date / enrolment schedule) */
async function tmCourse(row: Row, ref: string) {
  const c = (await tm(row, 'GET', `/api/v1/external/courses/${ref}`)) as P
  return {
    modules: ((c.modules ?? []) as P[]).map((m) => ({ id: String(m._id ?? ''), title: String(m.title ?? '') })),
    drip: (c.drip ?? null) as { type?: string | null; modules?: P[] } | null,
  }
}

/** a new section in the course (and in its drip schedule, when it drips by date / enrolment) */
async function tmNewModule(row: Row, courseRef: string, title: string, openOn: string) {
  const before = await tmCourse(row, courseRef)
  const m = (await tm(row, 'POST', `/api/v1/external/courses/${courseRef}/modules`, { title })) as P
  let id = String((m as P)?._id ?? '')
  if (!id) {
    // not sent back: find it by its title among the course's sections now
    const after = await tmCourse(row, courseRef)
    id = after.modules.filter((x) => x.title === title && !before.modules.some((b) => b.id === x.id)).pop()?.id ?? ''
  }
  if (!id) throw new Error('TagMango didn’t return the new section.')
  const type = before.drip?.type ?? null
  if (type === 'by_date' || type === 'by_enrollment') {
    const old = (before.drip?.modules ?? []).map((x) => ({ moduleId: String(x.moduleId ?? ''), ...(type === 'by_date' ? { openOnDate: x.openOnDate ?? null } : { openAfterDays: x.openAfterDays ?? 0 }) }))
    const add = type === 'by_date' ? { moduleId: id, openOnDate: new Date(`${openOn}T00:00:00+05:30`).toISOString() } : { moduleId: id, openAfterDays: 0 }
    await tm(row, 'PATCH', `/api/v1/external/courses/${courseRef}`, { drip: { type, modules: [...old, add] } })
  }
  return id
}

async function batchRun(admin: SupabaseClient) {
  const { data: ws } = await admin
    .from('webinars')
    .select('id, tenant_id, title, tagmango_course_id, tagmango_mode, tagmango_section, tagmango_prefix, created_at')
    .eq('is_batch', true)
    .eq('tagmango_upload', true)
    .not('tagmango_course_id', 'is', null)
    .is('archived_at', null)
  let parts = 0
  const out: P[] = []
  for (const w of (ws ?? []) as BatchW[]) {
    if (parts >= TM_PARTS_PER_RUN) break
    const { data: course } = await admin.from('tm_courses').select('external_ref, title').eq('id', w.tagmango_course_id!).maybeSingle()
    if (!course?.external_ref) continue
    const { data: rowData } = await admin.from('integrations').select('id, tenant_id, config, is_enabled').eq('tenant_id', w.tenant_id).eq('provider', 'tagmango').order('connected_at', { ascending: true }).limit(1).maybeSingle()
    const row = rowData as Row | null
    if (!row || !hostOf(row) || !row.config.api_key) continue
    // its sessions that are over (from the last 30 days), oldest first
    const since = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10)
    const { data: evs } = await admin.from('events').select('id, event_date, start_time, end_time').eq('webinar_id', w.id).eq('is_cancelled', false).gte('event_date', since).order('event_date')
    const now = Date.now()
    const over = ((evs ?? []) as BatchE[]).filter((e) => Date.parse(`${e.event_date}T${(e.end_time ?? e.start_time).slice(0, 5)}:00+05:30`) < now)
    if (!over.length) continue
    // what's done already, and the sessions that happened (had a recording), for Day N
    const { data: rows } = await admin.from('batch_tm_uploads').select('*').eq('webinar_id', w.id)
    const ups = (rows ?? []) as P[]
    const { data: allEv } = await admin.from('events').select('id, event_date').eq('webinar_id', w.id).eq('is_cancelled', false).order('event_date')
    const evIds = ((allEv ?? []) as { id: string; event_date: string }[]).map((e) => e.id)
    const { data: recsAll } = await admin.from('meeting_recordings').select('id, event_id, recorded_at, video_path, zoom_files').in('event_id', evIds.length ? evIds : ['00000000-0000-0000-0000-000000000000']).order('recorded_at')
    const recsBy = new Map<string, Rec[]>()
    for (const r of (recsAll ?? []) as (Rec & { event_id: string })[]) recsBy.set(r.event_id, [...(recsBy.get(r.event_id) ?? []), r])
    const held = ((allEv ?? []) as { id: string; event_date: string }[]).filter((e) => (recsBy.get(e.id) ?? []).length)
    // the name: {N} = the day number (no {N}: the number at the end); empty = "Day {N}"
    const tpl = (w.tagmango_prefix ?? '').trim() || 'Day {N}'
    const dayName = (n: number) => (tpl.includes('{N}') ? tpl.split('{N}').join(String(n)) : `${tpl} ${n}`)

    for (const e of over) {
      if (parts >= TM_PARTS_PER_RUN) break
      const mine = ups.filter((u) => u.event_id === e.id)
      if (mine.length && mine.every((u) => u.status === 'done' || u.status === 'no_recording' || (u.status === 'error' && Number(u.tries ?? 0) >= 3))) continue
      const recs = recsBy.get(e.id) ?? []
      const endedAt = Date.parse(`${e.event_date}T${(e.end_time ?? e.start_time).slice(0, 5)}:00+05:30`)
      if (!recs.length) {
        // no recording a day after it ended: nothing to upload
        if (now - endedAt > 24 * 3600000 && !mine.some((u) => u.status === 'no_recording'))
          await admin
            .from('batch_tm_uploads')
            .upsert({ tenant_id: w.tenant_id, webinar_id: w.id, event_id: e.id, part: 1, status: 'no_recording', error: 'No Zoom cloud recording for this session.', updated_at: new Date().toISOString() }, { onConflict: 'event_id,part' })
        continue
      }
      const dayNo = held.findIndex((h) => h.id === e.id) + 1
      const many = recs.length > 1
      // the section for this session: made once (on its first part), then reused
      let moduleRef = String(mine.find((u) => u.module_ref)?.module_ref ?? '')
      for (let i = 0; i < recs.length && parts < TM_PARTS_PER_RUN; i++) {
        const part = i + 1
        const have = mine.find((u) => Number(u.part) === part)
        if (have && (have.status === 'done' || (have.status === 'error' && Number(have.tries ?? 0) >= 3))) continue
        const title = `${dayName(dayNo)}${many ? ` – Part ${part}` : ''}`
        const base = { tenant_id: w.tenant_id, webinar_id: w.id, event_id: e.id, recording_id: recs[i].id, part, day_no: dayNo, title, course_ref: String(course.external_ref) }
        parts++
        try {
          const link = await tmLink(admin, recs[i].id)
          // the video isn't saved yet (BizDock copies it from Zoom first): next run
          if (!link.url) {
            if (now - endedAt > 48 * 3600000) throw new Error(link.error ?? 'The recording’s video isn’t available.')
            parts--
            continue
          }
          if (!moduleRef) {
            if ((w.tagmango_mode ?? 'section') === 'chapter') {
              const name = (w.tagmango_section ?? '').trim() || 'Recordings'
              const c = await tmCourse(row, String(course.external_ref))
              moduleRef = c.modules.find((m) => m.title.trim().toLowerCase() === name.toLowerCase())?.id ?? ''
              if (!moduleRef) moduleRef = await tmNewModule(row, String(course.external_ref), name, e.event_date)
            } else moduleRef = await tmNewModule(row, String(course.external_ref), dayName(dayNo), e.event_date)
          }
          const ch = (await tm(row, 'POST', `/api/v1/external/modules/${moduleRef}/chapters`, {
            title,
            description: `${w.title}: ${title} recording.`,
            contentType: 'video',
            content: link.url,
            isFree: true,
          })) as P
          const row1 = { ...base, module_ref: moduleRef, chapter_ref: String(ch?._id ?? ''), status: 'done', error: null, tries: Number(have?.tries ?? 0) + 1, updated_at: new Date().toISOString() }
          await admin.from('batch_tm_uploads').upsert(row1, { onConflict: 'event_id,part' })
          out.push({ batch: w.id, event: e.id, title, ok: true })
        } catch (err) {
          await admin
            .from('batch_tm_uploads')
            .upsert({ ...base, module_ref: moduleRef || null, status: 'error', error: (err as Error).message.slice(0, 300), tries: Number(have?.tries ?? 0) + 1, updated_at: new Date().toISOString() }, { onConflict: 'event_id,part' })
          out.push({ batch: w.id, event: e.id, title, error: (err as Error).message })
        }
      }
    }
  }
  return out
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return fail('Use POST', 405)
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })
  const url = new URL(req.url)

  // ---- TagMango webhooks (Platform Integrations): start the TagMango workflows ----
  const seg = url.pathname.split('/').filter(Boolean)
  const at = seg.indexOf('h')
  if (at >= 0 && seg[at + 1]) {
    const { data: row } = await admin.from('integrations').select('id, tenant_id, config, is_enabled').eq('provider', 'tagmango').eq('config->>hook_key', seg[at + 1]).maybeSingle()
    if (!row) return json({ ok: false }, 404)
    const p = (await req.json().catch(() => ({}))) as P
    const log = await onHook(admin, row as Row, seg[at + 2] ?? 'webhook', p)
    await admin.from('tagmango_events').insert({ tenant_id: row.tenant_id, integration_id: row.id, ...log, payload: p })
    // paid / failed: this person's runs waiting in a Wait for payment step go on now
    const lead = (log as { lead_id?: string }).lead_id
    if (lead && log.status === 'ok' && /^order_(completed|failed)/.test(String(log.result ?? ''))) await admin.rpc('tagmango_wake_runs', { p_tenant: row.tenant_id, p_lead: lead })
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
      // dollar / euro orders: TagMango's rupee amount and rate
      const fx = 'idle' in res ? await fxRun(admin, r) : undefined
      // then the ₹0 coupon orders (every 6 hours, a few people per run)
      const coupon = 'idle' in res && (!manual || 'idle' in manual || ('done' in manual && manual.done)) ? await couponRun(admin, r, b.coupon === true) : undefined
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
      out.push({ id: r.id, ...res, ...(manual ? { manual } : {}), ...(coupon ? { coupon } : {}), ...(fx && !('idle' in fx) ? { fx } : {}), ...(given ? { given } : {}) })
    }
    // Batches → Upload on TagMango: the recordings of the sessions that are over (a few a minute)
    let batches: P[] = []
    try {
      batches = await batchRun(admin)
    } catch (e) {
      batches = [{ error: (e as Error).message }]
    }
    return json({ ok: true, runs: out, ...(batches.length ? { batches } : {}) })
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
    // by tenant (several TagMango accounts): the main one, connected first
    sel = q.id ? sel.eq('id', q.id) : sel.eq('tenant_id', q.tenant ?? '').order('connected_at', { ascending: true }).limit(1)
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
  if (b.action === 'register') {
    const row = await mine({ id: String(b.id ?? '') })
    if (!row) return fail('TagMango isn’t connected.', 404)
    try {
      const r = await registerHooks(admin, row)
      return r.ok ? json(r) : fail(r.errors[0] ?? 'TagMango didn’t accept the events.')
    } catch (e) {
      return fail((e as Error).message)
    }
  }
  if (b.action === 'sync') {
    // one account (id) or every TagMango account of the workspace
    let ids: string[] = []
    if (b.id) ids = [String(b.id)]
    else {
      const { data: rows } = await asCaller.from('integrations').select('id').eq('provider', 'tagmango').eq('tenant_id', String(b.tenant_id ?? '')).order('connected_at', { ascending: true })
      ids = ((rows ?? []) as { id: string }[]).map((x) => x.id)
    }
    if (!ids.length) return fail('TagMango isn’t connected.', 404)
    let last: P = {}
    let ran = 0
    for (const id of ids) {
      const row = await mine({ id })
      if (!row || !row.is_enabled) continue
      const r = await run(admin, row, true)
      if ('error' in r && r.error) return fail(ids.length > 1 ? `${String(r.error)}` : String(r.error))
      last = r as P
      ran++
    }
    if (!ran) return fail('TagMango is paused in System Connections.')
    return json(last)
  }
  if (b.action === 'push') {
    const pid = String(b.purchase_id ?? '')
    // only someone who can see this purchase (row security) may send it
    const { data: seen } = await asCaller.from('purchases').select('id').eq('id', pid).maybeSingle()
    if (!seen) return fail('Purchase not found.', 404)
    const r = await pushPurchase(admin, pid)
    return r.error ? fail(String(r.error)) : json(r)
  }
  // ---- Courses → Services / Courses: read and change them on TagMango ----
  /** the caller's membership in that workspace; staff = support, the Owner / level 1 or Admin / HR */
  const who = async (tenantId: string) => {
    const { data: mem } = await admin
      .from('tenant_members')
      .select('is_support, status, roles(level, is_admin, is_system)')
      .eq('tenant_id', tenantId)
      .eq('user_id', me.user.id)
      .maybeSingle()
    if (!mem || mem.status !== 'active') return null
    const role = (mem.roles ?? null) as { level?: number; is_admin?: boolean; is_system?: boolean } | null
    return { staff: !!(mem.is_support || role?.is_system || (role?.level ?? 99) <= 1 || role?.is_admin) }
  }
  const tmRow = async (tenantId: string) => {
    // several TagMango accounts: courses and services are changed on the main one (connected first)
    const { data } = await admin.from('integrations').select('id, tenant_id, config, is_enabled').eq('tenant_id', tenantId).eq('provider', 'tagmango').order('connected_at', { ascending: true }).limit(1).maybeSingle()
    return (data as Row | null) ?? null
  }
  /** a TagMango service as TagMango has it now → the CRM (name / price / active, then its details) */
  const keepService = async (tenantId: string, m: P) => {
    const { error: e1 } = await admin.rpc('tagmango_import', { p_tenant: tenantId, p_kind: 'mango', p_rows: [m] })
    if (e1) throw new Error(`Saving: ${e1.message}`)
    const { data: id, error: e2 } = await admin.rpc('tagmango_service_meta', { p_tenant: tenantId, p_mango: m })
    if (e2) throw new Error(`Saving: ${e2.message}`)
    return id as string | null
  }
  /** only the fields we send to TagMango (it drops unknown ones anyway) */
  const serviceBody = (d: P, creating: boolean) => {
    const out: P = {}
    const pick = (k: string) => d[k] !== undefined && (out[k] = d[k])
    ;['title', 'description', 'isHidden', 'pricing', 'differentialPricing', 'settings', 'access', 'coverContents'].forEach(pick)
    // type, currency and recurring period can only be set when the service is made
    if (creating) ['type', 'currency', 'recurringType'].forEach(pick)
    if (d.price !== undefined && d.type !== 'free') out.price = d.price
    return out
  }
  const log = (tenantId: string, rowId: string, event: string, result: string, payload: P) =>
    admin.from('tagmango_events').insert({ tenant_id: tenantId, integration_id: rowId, event, status: 'ok', result, payload: { ...payload, by: me.user.email } })

  if (b.action === 'service_get') {
    const tenantId = String(b.tenant_id ?? '')
    if (!(await who(tenantId))) return fail('Not allowed.', 403)
    const row = await tmRow(tenantId)
    if (!row) return fail('TagMango isn’t connected.', 404)
    const { data: prod } = await admin.from('products').select('id, external_ref, source').eq('id', String(b.product_id ?? '')).eq('tenant_id', tenantId).maybeSingle()
    if (!prod || prod.source !== 'tagmango' || !prod.external_ref) return fail('This isn’t a TagMango service.', 404)
    try {
      const m = (await tm(row, 'GET', `/api/v1/external/mangos/${prod.external_ref}`)) as P
      await keepService(tenantId, m)
      return json({ ok: true, mango: m })
    } catch (e) {
      return fail((e as Error).message)
    }
  }
  if (b.action === 'service_save' || b.action === 'service_hide') {
    const tenantId = String(b.tenant_id ?? '')
    const w = await who(tenantId)
    if (!w?.staff) return fail('Only support, the Owner and Admin can change services.', 403)
    const row = await tmRow(tenantId)
    if (!row) return fail('TagMango isn’t connected.', 404)
    let ref: string | null = null
    if (b.product_id) {
      const { data: prod } = await admin.from('products').select('external_ref, source').eq('id', String(b.product_id)).eq('tenant_id', tenantId).maybeSingle()
      if (!prod || prod.source !== 'tagmango' || !prod.external_ref) return fail('This isn’t a TagMango service.', 404)
      ref = String(prod.external_ref)
    }
    try {
      let m: P
      if (b.action === 'service_hide') {
        if (!ref) return fail('Pick a service.')
        m = (await tm(row, 'PATCH', `/api/v1/external/mangos/${ref}`, { isHidden: b.hidden === true })) as P
      } else if (ref) m = (await tm(row, 'PATCH', `/api/v1/external/mangos/${ref}`, serviceBody((b.data ?? {}) as P, false))) as P
      else {
        const d = (b.data ?? {}) as P
        if (!String(d.title ?? '').trim()) return fail('Enter the service title.')
        m = (await tm(row, 'POST', '/api/v1/external/mangos', serviceBody(d, true))) as P
      }
      // TagMango's answer can be partial: read it back whole
      const id = String(m?._id ?? ref ?? '')
      const full = id ? ((await tm(row, 'GET', `/api/v1/external/mangos/${id}`)) as P) : m
      const pid = await keepService(tenantId, full)
      await log(tenantId, row.id, b.action, `${String(full.title ?? '')}: ${b.action === 'service_hide' ? (b.hidden ? 'hidden' : 'visible') : ref ? 'edited' : 'created'}`, { mango: id })
      return json({ ok: true, product_id: pid, mango: full })
    } catch (e) {
      return fail((e as Error).message)
    }
  }
  if (b.action === 'course_get') {
    // a course as TagMango has it now: information, settings, sections with chapters, drip (the course editor)
    const tenantId = String(b.tenant_id ?? '')
    if (!(await who(tenantId))) return fail('Not allowed.', 403)
    const row = await tmRow(tenantId)
    if (!row) return fail('TagMango isn’t connected.', 404)
    const { data: course } = await admin.from('tm_courses').select('id, external_ref').eq('id', String(b.course_id ?? '')).eq('tenant_id', tenantId).maybeSingle()
    if (!course) return fail('Course not found.', 404)
    try {
      const c = (await tm(row, 'GET', `/api/v1/external/courses/${course.external_ref}`)) as P
      // the CRM follows (title, description, cover, published, services)
      await admin.rpc('tagmango_courses_import', {
        p_tenant: tenantId,
        p_rows: [{ _id: c._id, title: c.title, description: c.description, coverImage: c.coverImage, isPublished: c.isPublished, mangoes: ((c.mangoes ?? []) as P[]).map((m) => ({ _id: String(m._id ?? m) })) }],
      })
      // TagMango service ids → CRM ids, for the pickers
      const refs = [...new Set([...((c.mangoes ?? []) as P[]).map((m) => String(m._id ?? m)), String(((c.settings as P | undefined)?.showAsLocked as P | undefined)?.mangoToSell ? (((c.settings as P).showAsLocked as P).mangoToSell as P)._id ?? ((c.settings as P).showAsLocked as P).mangoToSell : ''), ...((((c.settings as P | undefined)?.showAsLocked as P | undefined)?.mangoesToShowAsPaid ?? []) as P[]).map((m) => String((m as P)._id ?? m))])].filter(Boolean)
      const { data: ps } = await admin.from('products').select('id, external_ref').eq('tenant_id', tenantId).in('external_ref', refs.length ? refs : ['-'])
      const map = Object.fromEntries(((ps ?? []) as { id: string; external_ref: string }[]).map((p) => [p.external_ref, p.id]))
      return json({ ok: true, course: c, product_of: map })
    } catch (e) {
      return fail((e as Error).message)
    }
  }
  if (b.action === 'course_save') {
    const tenantId = String(b.tenant_id ?? '')
    const w = await who(tenantId)
    if (!w?.staff) return fail('Only support, the Owner and Admin can change courses.', 403)
    const row = await tmRow(tenantId)
    if (!row) return fail('TagMango isn’t connected.', 404)
    const d = (b.data ?? {}) as P
    const body: P = {}
    if (d.title !== undefined) body.title = String(d.title).trim()
    if (d.description !== undefined) body.description = String(d.description)
    if (d.isPublished !== undefined) body.isPublished = d.isPublished === true
    // the Information and Drip pages (TagMango's own field names)
    for (const k of ['instructor', 'coverImage', 'defaultVideoChapterThumbnail', 'drip']) if (d[k] !== undefined) body[k] = d[k]
    if (d.settings !== undefined && d.settings && typeof d.settings === 'object') {
      const st = d.settings as P
      const out: P = {}
      for (const k of ['enableDRM', 'disableQna', 'disableComments', 'validityInDays']) if (st[k] !== undefined) out[k] = st[k]
      if (st.showAsLocked !== undefined) {
        if (st.showAsLocked === null) out.showAsLocked = null
        else {
          // services as CRM ids → TagMango ids
          const sl = st.showAsLocked as { mangoToSell?: string | null; mangoesToShowAsPaid?: string[] }
          const ids = [...new Set([...(sl.mangoesToShowAsPaid ?? []), ...(sl.mangoToSell ? [sl.mangoToSell] : [])])]
          const { data: ps } = await admin.from('products').select('id, external_ref').eq('tenant_id', tenantId).in('id', ids.length ? ids : ['00000000-0000-0000-0000-000000000000'])
          const ref = new Map(((ps ?? []) as { id: string; external_ref: string }[]).map((p) => [p.id, p.external_ref]))
          out.showAsLocked = { mangoToSell: sl.mangoToSell ? (ref.get(sl.mangoToSell) ?? null) : null, mangoesToShowAsPaid: (sl.mangoesToShowAsPaid ?? []).map((x) => ref.get(x)).filter(Boolean) }
        }
      }
      body.settings = out
    }
    if (Array.isArray(d.product_ids)) {
      const ids = [...new Set((d.product_ids as unknown[]).map(String))]
      const { data: prods } = await admin.from('products').select('external_ref, source').eq('tenant_id', tenantId).in('id', ids)
      const mangoes = ((prods ?? []) as { external_ref: string | null; source: string | null }[]).filter((p) => p.source === 'tagmango' && p.external_ref).map((p) => String(p.external_ref))
      if (!mangoes.length) return fail('Pick at least one service that opens this course.')
      body.mangoes = mangoes
    }
    try {
      let course: { id: string; external_ref: string; title: string; description: string | null; cover_image: string | null; is_published: boolean | null } | null = null
      if (b.course_id) {
        const { data } = await admin.from('tm_courses').select('id, external_ref, title, description, cover_image, is_published').eq('id', String(b.course_id)).eq('tenant_id', tenantId).maybeSingle()
        course = data
        if (!course) return fail('Course not found.', 404)
      } else if (!body.title) return fail('Enter the course title.')
      else if (!body.mangoes) return fail('Pick at least one service that opens this course.')
      const r = (course
        ? await tm(row, 'PATCH', `/api/v1/external/courses/${course.external_ref}`, body)
        : await tm(row, 'POST', '/api/v1/external/courses', body)) as P | null
      const ref = String(r?._id ?? course?.external_ref ?? '')
      if (!ref) throw new Error('TagMango didn’t return the course.')
      const mangoes = Array.isArray(r?.mangoes) ? (r!.mangoes as P[]).map((m) => ({ _id: String((m as P)._id ?? m) })) : ((body.mangoes as string[] | undefined) ?? null)?.map((x) => ({ _id: x }))
      // keep the links as they are when TagMango doesn't send them back and none were changed
      let links = mangoes
      if (!links && course) {
        const { data: cur } = await admin.from('tm_course_services').select('products(external_ref)').eq('course_id', course.id).eq('active', true)
        links = ((cur ?? []) as unknown as { products: { external_ref: string } | null }[]).map((x) => ({ _id: String(x.products?.external_ref ?? '') })).filter((x) => x._id)
      }
      const { error } = await admin.rpc('tagmango_courses_import', {
        p_tenant: tenantId,
        p_rows: [
          {
            _id: ref,
            title: String(r?.title ?? body.title ?? course?.title ?? 'Course'),
            description: r?.description ?? body.description ?? course?.description ?? null,
            coverImage: r?.coverImage ?? course?.cover_image ?? null,
            isPublished: r?.isPublished ?? body.isPublished ?? course?.is_published ?? false,
            mangoes: links ?? [],
          },
        ],
      })
      if (error) throw new Error(`Saving: ${error.message}`)
      const { data: saved } = await admin.from('tm_courses').select('id').eq('tenant_id', tenantId).eq('external_ref', ref).maybeSingle()
      await log(tenantId, row.id, 'course_save', `${String(r?.title ?? body.title ?? course?.title ?? '')}: ${course ? 'edited' : 'created'}${body.isPublished !== undefined ? (body.isPublished ? ' · published' : ' · unpublished') : ''}`, { course: ref })
      return json({ ok: true, course_id: saved?.id ?? null })
    } catch (e) {
      return fail((e as Error).message)
    }
  }

  if (b.action === 'course_services') {
    // Courses → a course: set the services that open it, on TagMango (then the CRM's links follow).
    // Only support, the Owner / level 1 and Admin / HR of that workspace.
    const tenantId = String(b.tenant_id ?? '')
    const { data: mem } = await admin
      .from('tenant_members')
      .select('is_support, status, roles(level, is_admin, is_system)')
      .eq('tenant_id', tenantId)
      .eq('user_id', me.user.id)
      .maybeSingle()
    const role = (mem?.roles ?? null) as { level?: number; is_admin?: boolean; is_system?: boolean } | null
    if (!mem || mem.status !== 'active' || !(mem.is_support || role?.is_system || (role?.level ?? 99) <= 1 || role?.is_admin))
      return fail('Only support, the Owner and Admin can change a course’s services.', 403)
    const row = await tmRow(tenantId)
    if (!row) return fail('TagMango isn’t connected.', 404)
    const { data: course } = await admin.from('tm_courses').select('id, external_ref, title, description, cover_image, is_published').eq('id', String(b.course_id ?? '')).eq('tenant_id', tenantId).maybeSingle()
    if (!course) return fail('Course not found.', 404)
    const ids = [...new Set(((b.product_ids ?? []) as unknown[]).map(String))]
    if (!ids.length) return fail('A course needs at least one service.')
    const { data: prods } = await admin.from('products').select('id, external_ref, source').eq('tenant_id', tenantId).in('id', ids)
    const mangoes = ((prods ?? []) as { external_ref: string | null; source: string | null }[]).filter((p) => p.source === 'tagmango' && p.external_ref).map((p) => String(p.external_ref))
    if (mangoes.length !== ids.length) return fail('Only TagMango services can open a TagMango course.')
    try {
      // the whole list every time (TagMango keeps exactly what's sent)
      const r = (await tm(row as Row, 'PATCH', `/api/v1/external/courses/${course.external_ref}`, { mangoes })) as P | null
      const back = (r && Array.isArray(r.mangoes) ? (r.mangoes as P[]).map((m) => ({ _id: String(m._id ?? m) })) : mangoes.map((m) => ({ _id: m })))
      const { error } = await admin.rpc('tagmango_courses_import', {
        p_tenant: tenantId,
        p_rows: [
          {
            _id: course.external_ref,
            title: String(r?.title ?? course.title),
            description: r?.description ?? course.description,
            coverImage: r?.coverImage ?? course.cover_image,
            isPublished: r?.isPublished ?? course.is_published,
            mangoes: back,
          },
        ],
      })
      if (error) throw new Error(`Saving: ${error.message}`)
      await admin.from('tagmango_events').insert({ tenant_id: tenantId, integration_id: row.id, event: 'course_services', status: 'ok', result: `${course.title}: ${back.length} services`, payload: { course: course.external_ref, mangoes, by: me.user.email } })
      return json({ ok: true, services: back.length })
    } catch (e) {
      return fail((e as Error).message)
    }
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
  // several TagMango accounts: the order goes to the main one (connected first)
  const { data: r0 } = await admin.from('integrations').select('id, tenant_id, config, is_enabled').eq('tenant_id', p.tenant_id).eq('provider', 'tagmango').order('connected_at', { ascending: true }).limit(1).maybeSingle()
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
