// zoho: a workspace's Zoho CRM (System Connections → Zoho CRM), copied into BizDock while the workspace moves off Zoho.
//
//   POST { action: 'test', id }                 from the app (System Connections): swaps the one-time code for a refresh
//                                               token, lists the Zoho modules, starts the first copy
//   POST { action: 'cron', id } + x-cron-secret every minute while the first copy runs, then every 15 minutes: each
//                                               module in turn, 200 records a page, into zoho_records (changed records only
//                                               after the first copy), plus the Zoho users; then zoho_map_batch maps
//                                               what's new into BizDock (leads, customers, products, purchases, …)
//
// Keys (client secret, refresh token) never reach the browser. Zoho data centre: config.dc (in / com / eu / com.au / jp).
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2.49.4'

// deno-lint-ignore no-explicit-any
type Db = SupabaseClient<any, any, any>
type Row = { id: string; tenant_id: string; config: Record<string, string>; is_enabled: boolean }
type Rec = Record<string, unknown> & { id: string; Modified_Time?: string }

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-secret',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
const fail = (message: string, status = 400) => json({ error: message }, status)

// copying stops after this; the rest of the run maps the copied records into BizDock (zoho_map_batch, up to 40 s)
const RUN_MS = 30_000
const API = 'v8'
// Zoho modules not worth copying (settings-like, or not records of people / sales / activities)
const SKIP = new Set(['Home', 'Analytics', 'Reports', 'Dashboards', 'Feeds', 'Approvals', 'Documents', 'Projects', 'Social', 'Forecasts', 'Visits', 'Actions_Performed', 'Email_Sentiment', 'Email_Analytics', 'Email_Template_Analytics', 'Attachments', 'Activities'])

async function ownRow(asCaller: Db, admin: Db, id: string) {
  const { data: ok } = await asCaller.from('integrations').select('id').eq('id', id).eq('provider', 'zoho').maybeSingle()
  if (!ok) return null
  const { data } = await admin.from('integrations').select('id, tenant_id, config, is_enabled').eq('id', (ok as { id: string }).id).maybeSingle()
  return data as Row | null
}

const dcOf = (row: Row) => {
  const d = String(row.config.dc ?? 'in').trim().replace(/^\./, '') || 'in'
  return ['in', 'com', 'eu', 'com.au', 'jp', 'ca', 'sa', 'uk', 'com.cn'].includes(d) ? d : 'in'
}

async function saveConfig(admin: Db, row: Row, patch: Record<string, string | null>) {
  const config = { ...row.config }
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete config[k]
    else config[k] = v
  }
  row.config = config
  await admin.from('integrations').update({ config }).eq('id', row.id)
}

/** an access token (kept in config for its hour), from the refresh token */
async function token(admin: Db, row: Row): Promise<string> {
  const exp = Number(row.config.access_expires ?? 0)
  if (row.config.access_token && exp > Date.now() + 60_000) return row.config.access_token
  const refresh = String(row.config.refresh_token ?? '')
  if (!refresh) throw new Error('Not connected yet: generate a code in Zoho’s API console and connect again.')
  const p = new URLSearchParams({ refresh_token: refresh, client_id: String(row.config.client_id ?? '').trim(), client_secret: String(row.config.client_secret ?? '').trim(), grant_type: 'refresh_token' })
  const res = await fetch(`https://accounts.zoho.${dcOf(row)}/oauth/v2/token?${p}`, { method: 'POST' })
  const b = await res.json().catch(() => ({}))
  if (!b.access_token) throw new Error(`Zoho refused the refresh token: ${b.error ?? res.status}`)
  await saveConfig(admin, row, { access_token: b.access_token, access_expires: String(Date.now() + (Number(b.expires_in ?? 3600) - 60) * 1000), ...(b.api_domain ? { api_domain: b.api_domain } : {}) })
  return b.access_token
}

async function zoho(admin: Db, row: Row, path: string, headers: Record<string, string> = {}) {
  const t = await token(admin, row)
  const base = row.config.api_domain || `https://www.zohoapis.${dcOf(row)}`
  const res = await fetch(`${base}/crm/${API}${path}`, { headers: { Authorization: `Zoho-oauthtoken ${t}`, ...headers } })
  if (res.status === 204 || res.status === 304) return { status: res.status, body: {} as Record<string, unknown> }
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>
  if (!res.ok) {
    const code = String((body as { code?: string }).code ?? res.status)
    const msg = String((body as { message?: string }).message ?? '')
    throw Object.assign(new Error(`Zoho ${path.split('?')[0]}: ${code}${msg ? ` – ${msg}` : ''}`), { code })
  }
  return { status: res.status, body }
}

/** the modules to copy, saved in zoho_sync_state (new ones added; the copy of each goes on from where it got to) */
async function listModules(admin: Db, row: Row) {
  const { body } = await zoho(admin, row, '/settings/modules')
  const mods = ((body.modules ?? []) as { api_name: string; plural_label?: string; api_supported?: boolean; generated_type?: string }[])
    .filter((m) => m.api_supported && !SKIP.has(m.api_name) && m.generated_type !== 'linking' && m.generated_type !== 'subform')
  const rows = [
    ...mods.map((m) => ({ integration_id: row.id, module: m.api_name, tenant_id: row.tenant_id, label: m.plural_label ?? m.api_name, api_supported: true })),
    { integration_id: row.id, module: 'Users', tenant_id: row.tenant_id, label: 'Users', api_supported: true },
  ]
  const { data: have } = await admin.from('zoho_sync_state').select('module').eq('integration_id', row.id)
  const known = new Set(((have ?? []) as { module: string }[]).map((x) => x.module))
  const add = rows.filter((r) => !known.has(r.module))
  if (add.length) await admin.from('zoho_sync_state').insert(add)
  return rows.map((r) => r.label)
}

const fieldCache = new Map<string, string[]>()
async function fieldsOf(admin: Db, row: Row, module: string) {
  const key = `${row.id}:${module}`
  if (fieldCache.has(key)) return fieldCache.get(key)!
  const { body } = await zoho(admin, row, `/settings/fields?module=${encodeURIComponent(module)}`)
  const f = ((body.fields ?? []) as { api_name: string; data_type?: string }[])
    .filter((x) => x.data_type !== 'subform' && x.data_type !== 'multiselectlookup' && x.data_type !== 'formula_rollup')
    .map((x) => x.api_name)
  fieldCache.set(key, f)
  return f
}

async function save(admin: Db, row: Row, module: string, recs: Rec[]) {
  if (!recs.length) return
  const rows = recs.map((r) => ({
    tenant_id: row.tenant_id,
    integration_id: row.id,
    module,
    zoho_id: String(r.id),
    data: r,
    modified_at: (r.Modified_Time as string) ?? null,
    fetched_at: new Date().toISOString(),
    mapped_at: null,
  }))
  for (let i = 0; i < rows.length; i += 200) {
    const { error } = await admin.from('zoho_records').upsert(rows.slice(i, i + 200), { onConflict: 'integration_id,module,zoho_id' })
    if (error) throw new Error(`saving ${module}: ${error.message}`)
  }
}

/** one page of a module: its records with every field (Zoho gives 50 fields a call, so wide modules take a few calls) */
async function page(admin: Db, row: Row, module: string, opts: { pageToken?: string | null; since?: string | null }) {
  const fields = await fieldsOf(admin, row, module)
  const first = ['id', 'Modified_Time', ...fields.filter((f) => f !== 'id' && f !== 'Modified_Time')]
  const chunk0 = first.slice(0, 50)
  const q = new URLSearchParams({ fields: chunk0.join(','), per_page: '200' })
  if (opts.pageToken) q.set('page_token', opts.pageToken)
  const headers: Record<string, string> = opts.since ? { 'If-Modified-Since': new Date(opts.since).toISOString().replace(/\.\d{3}Z$/, '+00:00') } : {}
  const { body } = await zoho(admin, row, `/${module}?${q}`, headers)
  const recs = ((body.data ?? []) as Rec[])
  // the other fields, 50 at a time, for these records (by id)
  for (let i = 50; i < first.length && recs.length; i += 50) {
    const more = first.slice(i, i + 50)
    for (let j = 0; j < recs.length; j += 100) {
      const ids = recs.slice(j, j + 100).map((r) => r.id)
      const { body: b2 } = await zoho(admin, row, `/${module}?ids=${ids.join(',')}&fields=${encodeURIComponent(['id', ...more].join(','))}`)
      const byId = new Map(((b2.data ?? []) as Rec[]).map((r) => [String(r.id), r]))
      for (const r of recs) Object.assign(r, byId.get(String(r.id)) ?? {})
    }
  }
  const info = (body.info ?? {}) as { more_records?: boolean; next_page_token?: string }
  return { recs, more: !!info.more_records, next: info.next_page_token ?? null }
}

async function users(admin: Db, row: Row) {
  const all: Rec[] = []
  for (let p = 1; p <= 20; p++) {
    const { body } = await zoho(admin, row, `/users?type=AllUsers&per_page=200&page=${p}`)
    const u = (body.users ?? []) as Rec[]
    all.push(...u)
    if (!(body.info as { more_records?: boolean } | undefined)?.more_records) break
  }
  await save(admin, row, 'Users', all)
  return all.length
}

type State = { module: string; page_token: string | null; full_done: boolean; since: string | null; total: number; api_supported: boolean }

/** one connection's run: each module in turn until the time is up */
async function run(admin: Db, row: Row, started: number) {
  const { data: st } = await admin.from('zoho_sync_state').select('module, page_token, full_done, since, total, api_supported').eq('integration_id', row.id).order('last_run', { ascending: true, nullsFirst: true })
  let states = (st ?? []) as State[]
  if (!states.length) {
    await listModules(admin, row)
    const { data } = await admin.from('zoho_sync_state').select('module, page_token, full_done, since, total, api_supported').eq('integration_id', row.id)
    states = (data ?? []) as State[]
  }
  // modules still on their first copy come first
  states.sort((a, b) => Number(a.full_done) - Number(b.full_done))
  const out: Record<string, number> = {}
  for (const s of states) {
    if (!s.api_supported) continue
    if (Date.now() - started > RUN_MS) break
    const runStart = new Date().toISOString()
    try {
      if (s.module === 'Users') {
        const n = await users(admin, row)
        await admin.from('zoho_sync_state').update({ full_done: true, total: n, last_run: runStart, last_error: null }).eq('integration_id', row.id).eq('module', 'Users')
        out.Users = n
        continue
      }
      let token = s.full_done ? null : s.page_token
      let got = 0
      // first copy: page after page; after it: records changed since the last run
      for (;;) {
        if (Date.now() - started > RUN_MS) break
        const p = await page(admin, row, s.module, s.full_done ? { since: s.since, pageToken: token } : { pageToken: token })
        await save(admin, row, s.module, p.recs)
        got += p.recs.length
        token = p.next
        if (!p.more || !token) {
          token = null
          break
        }
        if (!s.full_done) await admin.from('zoho_sync_state').update({ page_token: token, total: s.total + got }).eq('integration_id', row.id).eq('module', s.module)
      }
      const finished = token === null
      await admin
        .from('zoho_sync_state')
        .update({
          page_token: finished ? null : token,
          full_done: s.full_done || finished,
          // changed records are asked from the start of the run that finished (a little before, to miss nothing)
          since: finished ? new Date(new Date(runStart).getTime() - 5 * 60_000).toISOString() : s.since,
          total: s.full_done ? s.total : s.total + got,
          last_run: runStart,
          last_error: null,
        })
        .eq('integration_id', row.id)
        .eq('module', s.module)
      out[s.module] = got
    } catch (e) {
      const err = e as Error & { code?: string }
      // a module this account can't read (no licence / no permission / not an API module): left out
      const off = ['NOT_SUPPORTED', 'INVALID_MODULE', 'OAUTH_SCOPE_MISMATCH', 'NO_PERMISSION', 'FEATURE_NOT_SUPPORTED', 'FEATURE_NOT_ENABLED'].includes(String(err.code))
      await admin.from('zoho_sync_state').update({ last_run: runStart, last_error: err.message, ...(off ? { api_supported: false } : {}) }).eq('integration_id', row.id).eq('module', s.module)
      if (String(err.message).includes('refresh token')) throw err
    }
  }
  return out
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return fail('Use POST', 405)
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })
  const b = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const started = Date.now()

  // ---- the database, every minute while copying, then every 15 minutes ----
  const cron = req.headers.get('x-cron-secret')
  if (cron) {
    const { data: secret } = await admin.rpc('workflow_cron_secret')
    if (!secret || cron !== secret) return fail('Not allowed', 401)
    let q = admin.from('integrations').select('id, tenant_id, config, is_enabled').eq('provider', 'zoho').eq('is_enabled', true)
    if (b.id) q = q.eq('id', String(b.id))
    const { data } = await q
    const out = []
    for (const r of (data ?? []) as Row[]) {
      if (!r.config?.refresh_token) continue
      try {
        const copied = await run(admin, r, started)
        // once an hour: records that waited for their lead / contact are tried again
        if (new Date().getUTCMinutes() === 0) await admin.rpc('zoho_retry_errors', { p_integration: r.id })
        // then into leads, customers, products, purchases, invoices, follow-ups (step 2)
        const { data: mapped, error: me } = await admin.rpc('zoho_map_batch', { p_integration: r.id, p_limit: 3000 })
        out.push({ id: r.id, copied, mapped: me ? me.message : mapped })
        await admin.from('integrations').update({ status: 'connected', last_error: null }).eq('id', r.id)
      } catch (e) {
        await admin.from('integrations').update({ status: 'error', last_error: (e as Error).message }).eq('id', r.id)
        out.push({ id: r.id, error: (e as Error).message })
      }
    }
    return json({ ok: true, accounts: out })
  }

  // ---- from the app ----
  const asCaller = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } },
  })
  const { data: me } = await asCaller.auth.getUser()
  if (!me.user) return fail('Please log in again.', 401)

  if (b.action === 'test') {
    const row = await ownRow(asCaller, admin, String(b.id ?? ''))
    if (!row) return fail('Connection not found.', 404)
    try {
      // a new one-time code (Self Client → Generate Code): swapped for the refresh token, then forgotten
      const code = String(row.config.grant_code ?? '').trim()
      if (code) {
        const p = new URLSearchParams({ code, client_id: String(row.config.client_id ?? '').trim(), client_secret: String(row.config.client_secret ?? '').trim(), grant_type: 'authorization_code' })
        const res = await fetch(`https://accounts.zoho.${dcOf(row)}/oauth/v2/token?${p}`, { method: 'POST' })
        const t = await res.json().catch(() => ({}))
        if (!t.refresh_token) {
          await saveConfig(admin, row, { grant_code: null })
          throw new Error(t.error === 'invalid_code' ? 'The code has expired or was used already: generate a new one in Zoho (it lasts 3–10 minutes) and connect again.' : `Zoho refused: ${t.error ?? res.status}`)
        }
        await saveConfig(admin, row, {
          grant_code: null,
          refresh_token: t.refresh_token,
          access_token: t.access_token,
          access_expires: String(Date.now() + (Number(t.expires_in ?? 3600) - 60) * 1000),
          api_domain: t.api_domain ?? `https://www.zohoapis.${dcOf(row)}`,
        })
      }
      const { body: org } = await zoho(admin, row, '/org')
      const o = ((org.org ?? []) as { company_name?: string }[])[0]
      const modules = await listModules(admin, row)
      await admin.from('integrations').update({ status: 'connected', last_error: null }).eq('id', row.id)
      await admin.rpc('zoho_kick_account', { p_id: row.id })
      return json({ ok: true, company: o?.company_name ?? null, modules })
    } catch (e) {
      await admin.from('integrations').update({ status: 'error', last_error: (e as Error).message }).eq('id', row.id)
      return fail((e as Error).message)
    }
  }

  return fail('Unknown action')
})
