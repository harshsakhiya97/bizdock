// google-oauth: "Connect Google Ads" and "Connect Google Drive" — BizDock's own Google app (OAuth), so a workspace connects
// in a popup (Google's login → Allow; Google Ads: tick the ad accounts) instead of making a Cloud project and pasting keys.
//
//   POST { action: 'start', tenant_id, back, kind?, integration_id? }  (the app, logged in; kind 'drive' = Google Drive, else
//        Google Ads; integration_id = Change accounts / Reconnect of that connection — a workspace can connect several Google logins)
//        → { url, state }: open url in the popup; the app polls
//        google_oauth_result(state)
//   GET  ?code=…&state=…  (Google sends the browser back here, through https://bizdock.in/api/google-oauth.php)
//        → the ad accounts this login sees go into the try's result (result.pick + accounts), then the popup goes to the
//        app's /google-connect page (back), where the person ticks which to bring in
//        Google Drive: saved straight away as the workspace's google_drive row (config.auth 'oauth', its login in
//        google_oauth_tokens); the popup's page shows how it went
//   POST { action: 'finish', state, customer_ids }  → saved as the workspace's google_ads row (config.auth 'oauth', its
//        login in google_oauth_tokens), the ad accounts in google_ad_accounts, and the first pull starts (google-ads)
//
// Keys: GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET (BizDock's Google app; no developer token — Google ended them in
// Sept 2026, access follows the Cloud project's level), pasted in the
// admin (System Connections → Google Ads app; public.platform_secrets) or set as edge function secrets. Logins never
// reach the browser.
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2.49.4'
import { platformSecret } from '../_shared/platform-secret.ts'

const V = 'v26'
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
// Google only accepts a redirect that's in the app's settings: bizdock.in/api/google-oauth.php hands the visit on to this
// function. It must match the Authorized redirect URI of BizDock's OAuth client exactly.
const redirectUri = () => Deno.env.get('GOOGLE_REDIRECT_URL') || 'https://bizdock.in/api/google-oauth.php'
const SCOPE = 'https://www.googleapis.com/auth/adwords openid email'
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive openid email'
// Email → Sign in with Gmail: read, send, mark read, archive and label the workspace's Gmail
const GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.modify openid email'
const newState = () => Array.from(crypto.getRandomValues(new Uint8Array(24)), (x) => x.toString(16).padStart(2, '0')).join('')
const digits = (s: unknown) => String(s ?? '').replace(/\D/g, '')

/** one ad account the login sees; via = the manager account it's reached through ('' = directly) */
type Found = { id: string; name: string | null; currency: string | null; via: string; via_name: string | null; already: boolean }
type Result = { kind?: string; ok?: boolean; pick?: boolean; message?: string; email?: string | null; accounts?: Found[]; integration_id?: string | null; back?: string | null }

/** the ad accounts a Google login can read: its own accounts, and the accounts under its manager accounts */
async function findAccounts(token: string, dev: string): Promise<Omit<Found, 'already'>[]> {
  const headers = (login = '') => {
    const h: Record<string, string> = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }
    if (dev) h['developer-token'] = dev
    if (login) h['login-customer-id'] = login
    return h
  }
  const fail = (d: unknown, status: number) => {
    const e = (Array.isArray(d) ? (d[0] as Record<string, unknown>)?.error : (d as Record<string, unknown>)?.error) as
      | { message?: string; details?: { errors?: { message?: string; errorCode?: Record<string, string> }[] }[] }
      | undefined
    const inner = e?.details?.flatMap((x) => x.errors ?? [])?.[0]
    const code = inner?.errorCode ? Object.values(inner.errorCode)[0] : ''
    if (code === 'DEVELOPER_TOKEN_NOT_APPROVED') return new Error('BizDock’s Google Ads access is still waiting for Google’s approval. Try again later.')
    if (code === 'CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION' || code === 'ACTION_NOT_PERMITTED') return new Error('BizDock’s Google Ads access is still waiting for Google’s approval. Try again later.')
    if (code === 'NOT_ADS_USER') return new Error('This Google login has no Google Ads account. Log in with the Google account you use for Google Ads.')
    return new Error(inner?.message ?? e?.message ?? `Google Ads error ${status}`)
  }
  const search = async (customer: string, q: string, login = '') => {
    const r = await fetch(`https://googleads.googleapis.com/${V}/customers/${customer}/googleAds:searchStream`, { method: 'POST', headers: headers(login), body: JSON.stringify({ query: q }) })
    const d = await r.json().catch(() => null)
    if (!r.ok) throw fail(d, r.status)
    // deno-lint-ignore no-explicit-any
    return ((d ?? []) as { results?: Record<string, any>[] }[]).flatMap((b) => b.results ?? [])
  }
  const lr = await fetch(`https://googleads.googleapis.com/${V}/customers:listAccessibleCustomers`, { headers: headers() })
  const ld = await lr.json().catch(() => null)
  if (!lr.ok) throw fail(ld, lr.status)
  const ids = ((ld?.resourceNames ?? []) as string[]).map(digits).filter(Boolean).slice(0, 50)

  const out = new Map<string, Omit<Found, 'already'>>()
  for (const id of ids) {
    try {
      const [c] = await search(id, 'SELECT customer.id, customer.descriptive_name, customer.currency_code, customer.manager, customer.status FROM customer LIMIT 1')
      const cu = c?.customer ?? {}
      if (cu.status && cu.status !== 'ENABLED') continue
      if (!cu.manager) {
        out.set(id, { id, name: cu.descriptiveName ?? null, currency: cu.currencyCode ?? null, via: '', via_name: null })
        continue
      }
      // a manager account: its ad accounts (all levels), read through it
      const kids = await search(
        id,
        'SELECT customer_client.id, customer_client.descriptive_name, customer_client.currency_code, customer_client.manager, customer_client.status FROM customer_client WHERE customer_client.manager = false',
        id,
      )
      for (const k of kids) {
        const cc = k.customerClient ?? {}
        const kid = digits(cc.id)
        if (!kid || (cc.status && cc.status !== 'ENABLED') || out.get(kid)?.via === '') continue
        if (!out.has(kid)) out.set(kid, { id: kid, name: cc.descriptiveName ?? null, currency: cc.currencyCode ?? null, via: id, via_name: cu.descriptiveName ?? null })
      }
    } catch {
      // an account this login can't read: left out
    }
  }
  return [...out.values()].sort((a, b) => (a.name ?? a.id).localeCompare(b.name ?? b.id))
}

/** BizDock Drive's login comes back: saved as BizDock's own Drive (platform_drive), then the admin's page */
async function bizdockDrive(admin: SupabaseClient, stateId: string, q: URLSearchParams, clientId: string, clientSecret: string) {
  const { data: st } = await admin.from('platform_drive_states').select('*').eq('id', stateId).maybeSingle()
  const end = async (ok: boolean, message: string) => {
    if (st) await admin.from('platform_drive_states').update({ used_at: new Date().toISOString(), result: { ok, message } }).eq('id', stateId)
    if (st?.back) return Response.redirect(`${st.back}${st.back.includes('?') ? '&' : '?'}bizdock_drive=${ok ? 'ok' : 'error'}&message=${encodeURIComponent(message)}`, 302)
    return new Response(`${ok ? 'BizDock Drive connected' : 'BizDock Drive not connected'}: ${message}\nYou can close this window.`, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
  }
  if (!st || st.used_at) return end(false, 'This link has expired. Start again from admin → System Connections.')
  if (Date.now() - Date.parse(st.created_at) > 15 * 60_000) return end(false, 'This took too long. Start again.')
  if (q.get('error')) return end(false, q.get('error') === 'access_denied' ? 'You didn’t allow BizDock on Google.' : `Google said: ${q.get('error_description') ?? q.get('error')}`)
  const code = q.get('code')
  if (!code) return end(false, 'Google didn’t send a code. Try again.')
  if (!/auth\/drive(\s|$)/.test(String(q.get('scope') ?? ''))) return end(false, 'Google Drive access wasn’t allowed: tick the Google Drive box on Google’s page and try again.')
  const tr = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri(), grant_type: 'authorization_code' }),
  })
  const tok = await tr.json().catch(() => ({}))
  if (!tr.ok || !tok.access_token) return end(false, `Google refused the login: ${tok.error_description ?? tok.error ?? tr.status}`)
  if (!tok.refresh_token) return end(false, 'Google didn’t give a lasting login. Try again.')
  let email: string | null = null
  try {
    const part = String(tok.id_token ?? '').split('.')[1] ?? ''
    email = JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '='))).email ?? null
  } catch {
    email = null
  }
  const now = new Date().toISOString()
  const { error: tErr } = await admin.from('platform_drive_token').upsert({ id: 1, refresh_token: tok.refresh_token, updated_at: now })
  if (tErr) return end(false, tErr.message)
  // the first time: from now on new recordings are copied (older ones once "Copy existing recordings" is on)
  const { data: had } = await admin.from('platform_drive').select('id, connected_at, google_email').eq('id', 1).maybeSingle()
  const sameLogin = had?.google_email && email && had.google_email.toLowerCase() === email.toLowerCase()
  const { error } = had
    ? await admin
        .from('platform_drive')
        .update({
          google_email: email,
          status: 'connected',
          last_error: null,
          updated_at: now,
          ...(had.connected_at ? {} : { connected_at: now }),
          // another Google login: its own folder is picked again
          ...(sameLogin ? {} : { root_folder_id: null, root_folder_name: null }),
        })
        .eq('id', 1)
    : await admin.from('platform_drive').insert({ id: 1, google_email: email, status: 'connected', connected_at: now, updated_at: now })
  if (error) return end(false, error.message)
  return end(true, `BizDock Drive connected${email ? ` (${email})` : ''}.${sameLogin ? '' : ' Now pick its folder.'}`)
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } }) as SupabaseClient
  const clientId = await platformSecret(admin, 'GOOGLE_OAUTH_CLIENT_ID')
  const clientSecret = await platformSecret(admin, 'GOOGLE_OAUTH_CLIENT_SECRET')
  // no developer token: Google ended them in September 2026 (access follows the Cloud project)
  const dev = ''

  // ---- from the app ----
  if (req.method === 'POST') {
    const b = await req.json().catch(() => ({}))
    if (!clientId || !clientSecret) return json({ error: 'Connect Google Ads isn’t set up yet (BizDock’s Google app keys are missing).' }, 400)
    const asCaller = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
      global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } },
    })
    const { data: me } = await asCaller.auth.getUser()
    if (!me.user) return json({ error: 'Please log in again.' }, 401)

    if (b.action === 'start') {
      const tenantId = String(b.tenant_id ?? '')
      const kind = b.kind === 'drive' ? 'drive' : b.kind === 'gmail' ? 'gmail' : 'ads'
      // personal: the member's own Drive (My Profile → My connections), private to them; else the business's (System Connections)
      const personal = kind === 'drive' && !!b.personal
      const what = personal ? 'your own Google Drive' : kind === 'drive' ? 'Google Drive' : kind === 'gmail' ? 'Gmail' : 'Google Ads'
      const { data: may } = personal
        ? await asCaller.rpc('can_connect_personal', { p_tenant: tenantId, p_module: 'drive' })
        : await asCaller.rpc('can_manage_integrations', { p_tenant: tenantId })
      if (!may) return json({ error: personal ? 'You aren’t allowed to connect your own Google Drive (Access Control → Drive).' : `You need “Settings & integrations” access to connect ${what}.` }, 403)
      const { data: t } = await admin.from('tenants').select('connections').eq('id', tenantId).maybeSingle()
      if (!(t?.connections as Record<string, { allowed?: boolean }> | null)?.[personal ? 'my_google_drive' : kind === 'drive' ? 'google_drive' : kind === 'gmail' ? 'email' : 'google_ads']?.allowed)
        return json({ error: `Connecting ${what} isn’t enabled for your workspace. Ask BizDock to turn it on.` }, 400)
      const { data: m } = await admin.from('tenant_members').select('id').eq('tenant_id', tenantId).eq('user_id', me.user.id).maybeSingle()
      // the app's page the popup ends on (https, or http for localhost)
      const back = /^(https:\/\/[a-z0-9.-]+|http:\/\/localhost)(:\d+)?(\/[\w./-]*)?$/i.test(String(b.back ?? '')) ? String(b.back) : null
      const state = newState()
      // Drive: Reconnect / Change account renews this connection; Google Ads: Change accounts / Reconnect of one login
      const target = b.integration_id ? String(b.integration_id) : null
      if (personal && !m?.id) return json({ error: 'You aren’t a member of this workspace.' }, 403)
      const { error } = await admin.from('google_oauth_states').insert({ id: state, kind, tenant_id: tenantId, member_id: m?.id ?? null, user_id: me.user.id, result: { kind, back, target, personal } })
      if (error) return json({ error: error.message }, 500)
      const url = `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri(),
        response_type: 'code',
        scope: kind === 'drive' ? DRIVE_SCOPE : kind === 'gmail' ? GMAIL_SCOPE : SCOPE,
        access_type: 'offline',
        // always a renewable login (Google gives the refresh token only with consent)
        prompt: 'consent select_account',
        include_granted_scopes: 'true',
        state,
      })}`
      return json({ url, state })
    }

    if (b.action === 'finish') {
      const { data: st } = await admin.from('google_oauth_states').select('*').eq('id', String(b.state ?? '')).eq('user_id', me.user.id).maybeSingle()
      const prev = (st?.result ?? {}) as Result
      if (!st || !prev.pick || !st.refresh_token || Date.now() - Date.parse(st.created_at) > 30 * 60_000) return json({ error: 'This has expired: start again from BizDock → System Connections → Google Ads.' }, 400)
      const found = new Map((prev.accounts ?? []).map((a) => [a.id, a]))
      const picked = [...new Set(((b.customer_ids ?? []) as unknown[]).map(digits))].filter((id) => found.has(id))
      if (!picked.length) return json({ error: 'Tick at least one ad account.' }, 400)
      const tenantId = st.tenant_id as string
      const { data: may } = await asCaller.rpc('can_manage_integrations', { p_tenant: tenantId })
      if (!may) return json({ error: 'You need “Settings & integrations” access to connect Google Ads.' }, 403)

      // which Google Ads connection (a workspace can connect several Google logins): the one whose Change accounts /
      // Reconnect was pressed, else the one already connected with this Google login, else the one made with keys
      // (Connect Google Ads switches it over, its numbers stay) when it is the only one, else a new one
      const { data: rows } = await admin.from('integrations').select('id, config').eq('tenant_id', tenantId).eq('provider', 'google_ads')
      const all = (rows ?? []) as { id: string; config: Record<string, string> | null }[]
      const email = String(st.google_email ?? '').toLowerCase()
      const row =
        (prev as { target?: string | null }).target && all.find((x) => x.id === (prev as { target?: string | null }).target)
          ? all.find((x) => x.id === (prev as { target?: string | null }).target)!
          : (email && all.find((x) => x.config?.auth === 'oauth' && String(x.config?.google_email ?? '').toLowerCase() === email)) ||
            (all.length === 1 && all[0].config?.auth !== 'oauth' ? all[0] : null)
      const config: Record<string, string> = {
        auth: 'oauth',
        google_email: String(st.google_email ?? ''),
        customer_ids: picked.join(','),
        login_customer_id: '',
      }
      let integrationId: string
      if (row) {
        const { error } = await admin.from('integrations').update({ config, status: 'connected', last_error: null, is_enabled: true }).eq('id', row.id)
        if (error) return json({ error: error.message }, 500)
        integrationId = row.id
      } else {
        const { data: ins, error } = await admin
          .from('integrations')
          .insert({ tenant_id: tenantId, provider: 'google_ads', config, status: 'connected', is_enabled: true, connected_by: st.member_id })
          .select('id')
          .single()
        if (error) return json({ error: error.message }, 500)
        integrationId = ins.id
      }
      const { error: tErr } = await admin
        .from('google_oauth_tokens')
        .upsert({ integration_id: integrationId, refresh_token: st.refresh_token, google_email: st.google_email, updated_at: new Date().toISOString() })
      if (tErr) return json({ error: tErr.message }, 500)

      // the ticked accounts (with the manager they're read through); this login's others stop being brought in (their numbers stay)
      const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
      const back90 = new Date(Date.parse(today) - 90 * 86_400_000).toISOString().slice(0, 10)
      for (const id of picked) {
        const f = found.get(id)!
        const { data: had } = await admin.from('google_ad_accounts').select('id').eq('tenant_id', tenantId).eq('customer_id', id).maybeSingle()
        const base = { integration_id: integrationId, name: f.name, currency: f.currency, login_customer_id: f.via || null, is_enabled: true, is_manager: false, last_error: null }
        const { error } = had
          ? await admin.from('google_ad_accounts').update(base).eq('id', had.id)
          : await admin.from('google_ad_accounts').insert({ ...base, tenant_id: tenantId, customer_id: id, backfill_from: back90 })
        if (error) return json({ error: error.message }, 500)
      }
      await admin.from('google_ad_accounts').update({ is_enabled: false }).eq('tenant_id', tenantId).eq('integration_id', integrationId).not('customer_id', 'in', `(${picked.join(',')})`)

      // the login stays only with the connection
      const message = `${picked.length} Google Ads account${picked.length === 1 ? '' : 's'} connected${st.google_email ? ` (${st.google_email})` : ''}.`
      await admin
        .from('google_oauth_states')
        .update({ refresh_token: null, used_at: new Date().toISOString(), result: { ok: true, message, integration_id: integrationId, back: prev.back ?? null } })
        .eq('id', st.id)

      // first check and pull (google-ads, as the caller)
      const test = await fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/google-ads`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: req.headers.get('Authorization') ?? '', apikey: Deno.env.get('SUPABASE_ANON_KEY') ?? '' },
        body: JSON.stringify({ action: 'test', id: integrationId }),
      })
        .then((r) => r.json())
        .catch(() => ({}))
      if (test?.error) return json({ ok: true, message: `${message} But Google said: ${test.error}`, integration_id: integrationId })
      return json({ ok: true, message: `${message} Its numbers are being brought in.`, integration_id: integrationId })
    }
    return json({ error: 'Unknown action' }, 400)
  }

  // ---- Google sends the browser back ----
  const q = new URL(req.url).searchParams
  const stateId = q.get('state') ?? ''
  const { data: st } = stateId ? await admin.from('google_oauth_states').select('*').eq('id', stateId).maybeSingle() : { data: null }
  const back = ((st?.result ?? {}) as Result).back ?? null
  // the popup goes to the app's page, which reads the result
  const go = (r: Result) => {
    if (back) return Response.redirect(`${back}?state=${encodeURIComponent(stateId)}`, 302)
    return new Response(`${r.ok || r.pick ? 'Google: continue in BizDock' : 'Google not connected'}: ${r.message ?? ''}\nYou can close this window.`, {
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    })
  }
  const finish = async (r: Result, extra: Record<string, unknown> = {}) => {
    // the connection being renewed (Change accounts / Reconnect) stays with the try, for finish
    if (st) await admin.from('google_oauth_states').update({ result: { ...r, kind: st.kind, back, target: ((st.result ?? {}) as { target?: string | null }).target ?? null }, ...extra }).eq('id', st.id)
    return go(r)
  }
  // BizDock Drive (admin → System Connections): its own tries (state "bz…")
  if (!st && stateId.startsWith('bz')) return await bizdockDrive(admin, stateId, q, clientId, clientSecret)
  if (!st) return go({ ok: false, message: 'This link has expired. Start again from BizDock → System Connections.' })
  if (st.used_at || (st.result as Result | null)?.pick) return go((st.result ?? {}) as Result)
  if (Date.now() - Date.parse(st.created_at) > 15 * 60_000) return finish({ ok: false, message: 'This took too long. Start again from BizDock.' })
  if (q.get('error')) return finish({ ok: false, message: q.get('error') === 'access_denied' ? 'You didn’t allow BizDock on Google.' : `Google said: ${q.get('error_description') ?? q.get('error')}` })
  const code = q.get('code')
  if (!code) return finish({ ok: false, message: 'Google didn’t send a code. Try again.' })
  const isDrive = st.kind === 'drive'
  const isGmail = st.kind === 'gmail'
  if (isGmail && !String(q.get('scope') ?? '').includes('gmail.modify'))
    return finish({ ok: false, message: 'Gmail access wasn’t allowed: tick the Gmail box on Google’s page and try again.' })
  if (!isGmail && (isDrive ? !/auth\/drive(\s|$)/.test(String(q.get('scope') ?? '')) : !String(q.get('scope') ?? '').includes('adwords')))
    return finish({
      ok: false,
      message: isDrive
        ? 'Google Drive access wasn’t allowed: tick the Google Drive box on Google’s page and try again.'
        : 'Google Ads access wasn’t allowed: tick the Google Ads box on Google’s page and try again.',
    })

  try {
    const tr = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri(), grant_type: 'authorization_code' }),
    })
    const tok = await tr.json().catch(() => ({}))
    if (!tr.ok || !tok.access_token) return finish({ ok: false, message: `Google refused the login: ${tok.error_description ?? tok.error ?? tr.status}` })
    if (!tok.refresh_token) return finish({ ok: false, message: 'Google didn’t give a lasting login. Try again.' })
    // who logged in (the id token Google just gave us, straight from Google)
    let email: string | null = null
    try {
      const part = String(tok.id_token ?? '').split('.')[1] ?? ''
      email = JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '='))).email ?? null
    } catch {
      email = null
    }
    if (isGmail) {
      // System Connections → Email → Sign in with Gmail: one mailbox per Google login (Reconnect renews it)
      const { target } = (st.result ?? {}) as { target?: string }
      const { data: rows } = await admin.from('integrations').select('id, config').eq('tenant_id', st.tenant_id).eq('provider', 'email').is('owner_member_id', null)
      const list = (rows ?? []) as { id: string; config: Record<string, string> | null }[]
      const row = list.find((x) => x.id === target) ?? list.find((x) => email && x.config?.kind === 'gmail' && x.config?.email === email)
      let name: string | null = null
      try {
        const part = String(tok.id_token ?? '').split('.')[1] ?? ''
        name = JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '='))).name ?? null
      } catch {
        name = null
      }
      const config = { ...(row?.config ?? {}), kind: 'gmail', email: String(email ?? ''), display_name: row?.config?.display_name || name || '' }
      let integrationId: string
      if (row) {
        const { error } = await admin.from('integrations').update({ config, label: email ?? null, status: 'connected', last_error: null, is_enabled: true }).eq('id', row.id)
        if (error) return finish({ ok: false, message: error.message })
        integrationId = row.id
      } else {
        const { data: ins, error } = await admin
          .from('integrations')
          .insert({ tenant_id: st.tenant_id, provider: 'email', label: email ?? 'Gmail', config, status: 'connected', is_enabled: true, connected_by: st.member_id })
          .select('id')
          .single()
        if (error) return finish({ ok: false, message: error.message })
        integrationId = ins.id
      }
      const { error: tErr } = await admin
        .from('google_oauth_tokens')
        .upsert({ integration_id: integrationId, refresh_token: tok.refresh_token, google_email: email, updated_at: new Date().toISOString() })
      if (tErr) return finish({ ok: false, message: tErr.message })
      return finish({ ok: true, message: `Gmail connected${email ? ` (${email})` : ''}. Your mail comes in over the next few minutes.`, integration_id: integrationId }, { used_at: new Date().toISOString() })
    }
    if (isDrive) {
      // a workspace can connect several Drives: the one being reconnected, else the same Google login already here, else a new one
      const { target, personal } = (st.result ?? {}) as { target?: string; personal?: boolean }
      // the business's Drives, or (personal) this member's own
      let q = admin.from('integrations').select('id, config').eq('tenant_id', st.tenant_id).eq('provider', 'google_drive')
      q = personal ? q.eq('owner_member_id', st.member_id) : q.is('owner_member_id', null)
      const { data: rows } = await q
      const list = (rows ?? []) as { id: string; config: Record<string, string> | null }[]
      const row = list.find((x) => x.id === target) ?? list.find((x) => email && x.config?.google_email === email)
      const config = { ...(row?.config ?? {}), auth: 'oauth', google_email: String(email ?? '') }
      let integrationId: string
      if (row) {
        const { error } = await admin.from('integrations').update({ config, label: email ?? null, status: 'connected', last_error: null, is_enabled: true }).eq('id', row.id)
        if (error) return finish({ ok: false, message: error.message })
        integrationId = row.id
      } else {
        const { data: ins, error } = await admin
          .from('integrations')
          .insert({
            tenant_id: st.tenant_id,
            provider: 'google_drive',
            label: email ?? 'Google Drive',
            config,
            status: 'connected',
            is_enabled: true,
            connected_by: st.member_id,
            owner_member_id: personal ? st.member_id : null,
          })
          .select('id')
          .single()
        if (error) return finish({ ok: false, message: error.message })
        integrationId = ins.id
      }
      const { error: tErr } = await admin
        .from('google_oauth_tokens')
        .upsert({ integration_id: integrationId, refresh_token: tok.refresh_token, google_email: email, updated_at: new Date().toISOString() })
      if (tErr) return finish({ ok: false, message: tErr.message })
      return finish({ ok: true, message: `${personal ? 'Your Google Drive' : 'Google Drive'} connected${email ? ` (${email})` : ''}.`, integration_id: integrationId }, { used_at: new Date().toISOString() })
    }
    const list = await findAccounts(String(tok.access_token), dev)
    if (!list.length) return finish({ ok: false, message: `${email ?? 'This Google login'} has no Google Ads accounts it can read. Log in with the Google account you use for Google Ads.` })
    const { data: mine } = await admin.from('google_ad_accounts').select('customer_id').eq('tenant_id', st.tenant_id).eq('is_enabled', true)
    const have = new Set(((mine ?? []) as { customer_id: string }[]).map((x) => x.customer_id))
    const accounts: Found[] = list.map((a) => ({ ...a, already: have.has(a.id) }))
    return finish(
      { pick: true, email, message: `Pick the Google Ads accounts to bring in${email ? ` from ${email}` : ''}.`, accounts },
      { refresh_token: tok.refresh_token, google_email: email },
    )
  } catch (e) {
    return finish({ ok: false, message: (e as Error).message })
  }
})
