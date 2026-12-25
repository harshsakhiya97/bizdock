// wa-campaign: sends WhatsApp campaigns (WhatsApp → Campaign).
//
//   POST { action: 'cron' } + header x-cron-secret   → sends the due campaigns
//     (called by pg_cron every minute while one is due, and straight away when a send-now campaign is made;
//      the secret is the workflow runner's: public.workflow_cron_secret())
//   POST { action: 'test', tenant_id, account_id?, template, language?, numbers: [..], params? } + x-cron-secret
//     → sends one template to a few numbers through the same bulk path, and writes NOTHING (no campaign, no log,
//       no lead message): only for checking a provider; answers what the provider said
//   POST { action: 'backfill', tenant_id, after } + x-cron-secret → past sends still "sent": their status from WATI's
//     getMessages (matched by template and time); ~45 s a call, answers { next } (the last number done: send it as after) while numbers are left
//
// How each provider sends:
//   HelloRix → in bulk: up to 500 numbers in one call, each with its own values; HelloRix sends them and reports each
//              number by webhook (our recipient id goes as its reference, and is kept as the log's wati_id)
//   WATI     → in bulk: up to 200 numbers in one call (sendTemplateMessages); its webhooks find the log by the number
//   Interakt → no bulk API: 5 sends side by side, about 5 a second
// Due campaigns of different workspaces go side by side (up to 4 at once), so one big campaign doesn't hold up the rest.
// Each call runs up to ~50 seconds; a campaign is locked for 90 seconds while it is being sent, and the next
// call carries on with its numbers still queued. Every message is kept in whatsapp_logs (source 'campaign'),
// so delivered / read / replies come from the webhook; a lead's copy goes on its WhatsApp tab.
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2.49.4'
import { interaktSend } from '../_shared/interakt.ts'
import { waAccount } from '../_shared/wa_account.ts'
import { hellorix, hellorixList, hellorixSend } from '../_shared/hellorix_wa.ts'
import { templateMedia } from '../_shared/template_media.ts'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const RUN_MS = 50_000
const GAP_MS = 1_000
/** campaigns sent side by side in one call */
const PARALLEL_CAMPAIGNS = 4
/** numbers in one bulk call */
const HELLORIX_CHUNK = 500
const WATI_CHUNK = 200
/** Interakt: sends side by side (each at most one a second) */
const INTERAKT_WORKERS = 5

type Campaign = { id: string; tenant_id: string; account_id: string | null; name: string; template: string; template_language?: string | null; template_body: string | null; status: string }
type Recipient = { id: string; phone: string; lead_id: string | null; params: Record<string, string> }
/** one number's result in a bulk send */
type Result = { ok: boolean; id?: string | null; text?: string; error?: string }

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'Use POST' }, 405)
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })
  const { data: secret } = await admin.rpc('workflow_cron_secret')
  if (!secret || req.headers.get('x-cron-secret') !== secret) return json({ error: 'Not allowed' }, 401)
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
  // one-off: the status of past sends from WATI (their delivered / read webhooks were missed)
  if (body.action === 'backfill') return json(await backfill(admin, String(body.tenant_id), String(body.after ?? '')))
  if (body.action === 'test') return json(await testSend(admin, body))

  const started = Date.now()
  let sent = 0
  const done: string[] = []
  while (Date.now() - started < RUN_MS - GAP_MS) {
    // the due campaigns, oldest first: each claim locks one, so the next claim gets the next one
    const batch: Campaign[] = []
    for (let i = 0; i < PARALLEL_CAMPAIGNS; i++) {
      const { data: claimed, error } = await admin.rpc('wa_campaign_claim')
      if (error) return json({ error: error.message, campaigns: done.length, sent }, 500)
      const c = (claimed as Campaign[] | null)?.[0]
      if (!c) break
      batch.push(c)
    }
    if (!batch.length) break
    const counts = await Promise.all(batch.map((c) => sendCampaign(admin, c, started).catch(async (e) => {
      console.error('campaign', c.id, (e as Error).message)
      await admin.from('wa_campaigns').update({ locked_until: null }).eq('id', c.id)
      return 0
    })))
    sent += counts.reduce((a, b) => a + b, 0)
    done.push(...batch.map((c) => c.id))
  }
  return json({ ok: true, campaigns: done.length, sent })
})

async function sendCampaign(admin: SupabaseClient, c: Campaign, started: number): Promise<number> {
  let n = 0
  let wati: Wati
  try {
    wati = await connect(admin, c.tenant_id, c.account_id)
  } catch (e) {
    // not connected: every number fails with the reason, the campaign is done
    await admin.from('wa_campaign_recipients').update({ status: 'failed', error: (e as Error).message }).eq('campaign_id', c.id).eq('status', 'queued')
    await admin.from('wa_campaigns').update({ status: 'done', finished_at: new Date().toISOString(), locked_until: null }).eq('id', c.id)
    return 0
  }
  const broadcast = `bizdock_${c.name}`.replace(/[^a-zA-Z0-9_]+/g, '_').slice(0, 60)
  // HelloRix: the template's header file for numbers that have none (Replace image / video, else its sample)
  if (wati.hellorix) wati.media = await templateMedia(admin, c.tenant_id, wati.account, c.template)
  const size = wati.hellorix ? HELLORIX_CHUNK : wati.interakt ? INTERAKT_WORKERS * 10 : WATI_CHUNK
  const timeLeft = () => RUN_MS - GAP_MS - (Date.now() - started)

  while (timeLeft() > 5_000) {
    const { data: rows } = await admin
      .from('wa_campaign_recipients')
      .select('id, phone, lead_id, params')
      .eq('campaign_id', c.id)
      .eq('status', 'queued')
      .order('id')
      .limit(size)
    const list = (rows ?? []) as Recipient[]
    if (!list.length) {
      await admin.from('wa_campaigns').update({ status: 'done', finished_at: new Date().toISOString(), locked_until: null }).eq('id', c.id).eq('status', 'sending')
      return n
    }
    // cancelled (or held) meanwhile?
    const { data: now } = await admin.from('wa_campaigns').select('status').eq('id', c.id).maybeSingle()
    if (now?.status !== 'sending') return n
    // keep the lock while this part goes out
    await admin.from('wa_campaigns').update({ locked_until: new Date(Date.now() + 90_000).toISOString() }).eq('id', c.id)

    if (wati.interakt) {
      // no bulk API: a few at a time, each worker at most one a second
      let next = 0
      const worker = async () => {
        while (next < list.length && timeLeft() > 2_000) {
          const r = list[next++]
          const t0 = Date.now()
          await sendOne(admin, wati, c, r, broadcast)
          n++
          const wait = GAP_MS - (Date.now() - t0)
          if (wait > 0) await sleep(wait)
        }
      }
      await Promise.all(Array.from({ length: INTERAKT_WORKERS }, worker))
      continue
    }

    let results: Result[]
    if (wati.hellorix) {
      results = await bulkHellorix(wati.hellorix, c.template, c.template_language ?? undefined, list, `campaign:${c.id}`, `${c.id}:${list[0].id}:${list.length}`, wati.media)
    } else {
      const res = await bulkWati(wati, c.template, broadcast, list)
      if (res === null) {
        // WATI refused the bulk call itself: these numbers go one by one, as before
        for (const r of list) {
          if (timeLeft() < 2_000) break
          const t0 = Date.now()
          await sendOne(admin, wati, c, r, broadcast)
          n++
          const wait = GAP_MS - (Date.now() - t0)
          if (wait > 0) await sleep(wait)
        }
        continue
      }
      results = res
    }
    await saveResults(admin, wati, c, list, results)
    n += results.filter((x) => x.ok).length
  }
  // out of time: the next call carries on
  await admin.from('wa_campaigns').update({ locked_until: null }).eq('id', c.id)
  return n
}

/** the template's text with one number's values filled in */
const fill = (body: string, values: Record<string, string>) => body.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (m, k) => values[k] ?? m)
const cleanValues = (params: Record<string, string> | null | undefined) =>
  Object.fromEntries(Object.entries(params ?? {}).map(([k, v]) => [k, String(v ?? '').trim() || '-']))

/** a bulk part's results → logs, recipients and the leads' WhatsApp tabs (a few calls, not one per number) */
async function saveResults(admin: SupabaseClient, wati: Wati, c: Campaign, list: Recipient[], results: Result[]) {
  const at = new Date().toISOString()
  const logs = list.map((r, i) => {
    const x = results[i] ?? { ok: false, error: 'No answer for this number.' }
    const values = cleanValues(r.params)
    return {
      id: crypto.randomUUID(),
      tenant_id: c.tenant_id,
      account_id: wati.account,
      direction: 'out',
      phone: r.phone,
      lead_id: r.lead_id,
      template: c.template,
      body: x.text || fill(String(c.template_body ?? ''), values) || null,
      params: values,
      source: 'campaign',
      campaign_id: c.id,
      status: x.ok ? 'sent' : 'failed',
      error: x.ok ? null : (x.error ?? 'Not sent').slice(0, 300),
      wati_id: x.ok ? (x.id ?? null) : null,
    }
  })
  const { error: le } = await admin.from('whatsapp_logs').insert(logs)
  if (le) console.error('logs', le.message)
  const recips = list.map((r, i) => ({
    id: r.id,
    campaign_id: c.id,
    tenant_id: c.tenant_id,
    phone: r.phone,
    status: logs[i].status,
    error: logs[i].error,
    log_id: le ? null : logs[i].id,
    sent_at: at,
  }))
  const { error: re } = await admin.from('wa_campaign_recipients').upsert(recips, { onConflict: 'id' })
  if (re) throw new Error(`recipients: ${re.message}`)
  const leadRows = logs
    .filter((l) => l.status === 'sent' && l.lead_id)
    .map((l) => ({ tenant_id: c.tenant_id, lead_id: l.lead_id, channel: 'whatsapp', title: c.template, body: l.body, via: 'campaign' }))
  if (leadRows.length) {
    const { error: me } = await admin.from('lead_messages').insert(leadRows)
    if (me) console.error('lead messages', me.message)
  }
}

/** HelloRix: one call for many numbers, each with its own values; our recipient id goes as the reference */
const hrxText = new Map<string, { at: number; body: string }>()
async function bulkHellorix(cfg: Record<string, string>, template: string, language: string | undefined, list: Recipient[], campaign: string, requestId: string, media?: string | null): Promise<Result[]> {
  const phoneOf = (raw: string) => {
    let p = String(raw ?? '').replace(/\D/g, '')
    if (p.length === 10) p = `91${p}`
    return p
  }
  const to = list.map((r) => {
    const v = cleanValues(r.params)
    // (kept on the recipient too, so the log shows the file that went)
    if ((!v.header_url || v.header_url === '-') && media) (v.header_url = media), (r.params = { ...(r.params ?? {}), header_url: media })
    const variables = Object.fromEntries(Object.entries(v).filter(([k]) => /^\d+$/.test(k)))
    const buttons = Object.keys(v)
      .filter((k) => /^button_\d+$/.test(k))
      .sort((a, b) => Number(a.slice(7)) - Number(b.slice(7)))
      .map((k) => v[k])
      .filter((x) => x && x !== '-')
    return {
      phone: `+${phoneOf(r.phone)}`,
      reference: r.id,
      variables,
      ...(v.header_url && v.header_url !== '-' ? { media_url: v.header_url } : {}),
      ...(buttons.length ? { button_params: buttons } : {}),
    }
  })
  const from = cfg.number_from === 'provider' ? '' : String(cfg.business_number ?? '').trim()
  let d: Record<string, unknown>
  try {
    d = await hellorix(cfg, 'POST', '/whatsapp/messages', {
      template,
      ...(language ? { language } : {}),
      to,
      ...(from ? { from } : {}),
      default_region: 'IN',
      respect_quiet_hours: false,
      campaign,
      request_id: requestId,
    })
  } catch (e) {
    return list.map(() => ({ ok: false, error: (e as Error).message }))
  }
  // the template's text once (kept 10 minutes), for the logs
  const key = `${template}|${language ?? ''}`
  let hit = hrxText.get(key)
  if (!hit || Date.now() - hit.at > 600_000) {
    let body = ''
    try {
      const all = await hellorixList(cfg)
      const t = all.find((x) => x.elementName === template && (!language || x.language?.value === language)) ?? all.find((x) => x.elementName === template)
      body = t?.body ?? ''
    } catch {
      body = ''
    }
    hit = { at: Date.now(), body }
    hrxText.set(key, hit)
  }
  const recs = (d.recipients as Record<string, unknown>[] | undefined) ?? []
  return list.map((r, i) => {
    const x = recs.find((y) => Number(y.index) === i) ?? recs[i]
    const reason = x?.reason ? String(x.reason) : ''
    const bad = !d.id || /reject|fail|invalid/i.test(String(x?.status ?? '')) || !!reason
    if (bad) return { ok: false, error: reason ? `HelloRix didn’t send it: ${reason}` : 'HelloRix didn’t send it.' }
    return { ok: true, id: r.id, text: hit!.body ? fill(hit!.body, cleanValues(r.params)) : '' }
  })
}

/** WATI: one call for many numbers (sendTemplateMessages); null = the call itself was refused (send one by one) */
async function bulkWati(wati: Wati, template: string, broadcast: string, list: Recipient[]): Promise<Result[] | null> {
  const receivers = list.map((r) => ({
    whatsappNumber: String(r.phone ?? '').replace(/\D/g, ''),
    customParams: Object.entries(cleanValues(r.params)).map(([name, value]) => ({ name, value })),
  }))
  let res: Response
  try {
    res = await fetch(`${wati.base}/api/v1/sendTemplateMessages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${wati.token}`, accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ template_name: template, broadcast_name: broadcast, receivers }),
    })
  } catch (e) {
    // no answer at all: WATI may or may not have taken them, so they're not sent again (marked failed with the reason)
    return list.map(() => ({ ok: false, error: `WATI didn’t answer: ${(e as Error).message}`.slice(0, 300) }))
  }
  const text = await res.text()
  let out: Record<string, unknown> = {}
  try {
    out = text ? JSON.parse(text) : {}
  } catch {
    out = { info: text.slice(0, 300) }
  }
  if (res.status === 401 || res.status === 403) return list.map(() => ({ ok: false, error: 'WATI refused the access token.' }))
  if (!res.ok || out.result === false) {
    console.error('wati bulk refused', res.status, text.slice(0, 300))
    return null
  }
  const errs = (out.errors ?? {}) as Record<string, unknown>
  const badNums = new Set(((errs.invalidWhatsappNumbers as string[] | undefined) ?? []).map((x) => String(x).replace(/\D/g, '')))
  const badParams = new Set(((errs.invalidCustomParameters as string[] | undefined) ?? []).map((x) => String(x).replace(/\D/g, '')))
  return receivers.map((r) => {
    if (badNums.has(r.whatsappNumber)) return { ok: false, error: `WATI: +${r.whatsappNumber} is not on WhatsApp.` }
    if (badParams.has(r.whatsappNumber)) return { ok: false, error: 'WATI: this number’s template values are wrong.' }
    return { ok: true, id: null }
  })
}

/** a test send to a few numbers through the bulk path: nothing is written anywhere */
async function testSend(admin: SupabaseClient, b: Record<string, unknown>) {
  const tenant = String(b.tenant_id ?? '')
  const template = String(b.template ?? '')
  const numbers = ((b.numbers as unknown[]) ?? []).map((x) => String(x).replace(/\D/g, '')).filter((x) => x.length >= 10).slice(0, 5)
  if (!tenant || !template || !numbers.length) return { error: 'tenant_id, template and numbers are needed' }
  const wati = await connect(admin, tenant, b.account_id ? String(b.account_id) : null)
  const params = (b.params ?? {}) as Record<string, string>
  const list: Recipient[] = numbers.map((phone) => ({ id: crypto.randomUUID(), phone, lead_id: null, params }))
  const vendor = wati.hellorix ? 'hellorix' : wati.interakt ? 'interakt' : 'wati'
  if (wati.interakt) {
    const results = await Promise.all(list.map(async (r) => {
      try {
        const s = await interaktSend(wati.interakt!, r.phone, template, cleanValues(params), 'bizdock_test')
        return { ok: true, id: s.id }
      } catch (e) {
        return { ok: false, error: (e as Error).message }
      }
    }))
    return { vendor, results }
  }
  if (wati.hellorix) {
    const media = await templateMedia(admin, tenant, wati.account, template)
    const results = await bulkHellorix(wati.hellorix, template, b.language ? String(b.language) : undefined, list, 'bizdock_test', `test:${crypto.randomUUID()}`, media)
    return { vendor, results }
  }
  const results = await bulkWati(wati, template, 'bizdock_test', list)
  return { vendor, results: results ?? 'WATI refused the bulk call' }
}

type Wati = { base: string; token: string; account: string; interakt?: Record<string, string>; hellorix?: Record<string, string>; media?: string | null }
/** the campaign's WhatsApp account (none saved = the default account) */
async function connect(admin: SupabaseClient, tenantId: string, accountId?: string | null): Promise<Wati> {
  const acc = await waAccount(admin, tenantId, accountId)
  const cfg = acc.cfg
  if (cfg.vendor === 'interakt') return { base: '', token: '', account: acc.id, interakt: cfg }
  if (cfg.vendor === 'hellorix') return { base: '', token: '', account: acc.id, hellorix: cfg }
  if (cfg.vendor !== 'wati') throw new Error('Only WATI, Interakt and HelloRix can send campaigns for now.')
  const base = (cfg.api_endpoint ?? '').trim().replace(/\/+$/, '').replace(/\/api\/v\d.*$/, '')
  const token = (cfg.access_token ?? '').trim().replace(/^Bearer\s+/i, '')
  if (!/^https:\/\/[^/]+\/\w+/.test(base) || !token) throw new Error('The WATI API endpoint or access token is missing (System Connections).')
  return { base, token, account: acc.id }
}

async function sendOne(admin: SupabaseClient, wati: Wati, c: Campaign, r: Recipient, broadcast: string) {
  const parameters = Object.entries(r.params ?? {}).map(([name, value]) => ({ name, value: String(value ?? '').trim() || '-' }))
  const values = Object.fromEntries(parameters.map((p) => [p.name, p.value]))
  const body = String(c.template_body ?? '').replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (m, k) => values[k] ?? m)
  const logRow = {
    tenant_id: c.tenant_id,
    account_id: wati.account,
    direction: 'out',
    phone: r.phone,
    lead_id: r.lead_id,
    template: c.template,
    body: body || null,
    params: values,
    source: 'campaign',
    campaign_id: c.id,
  }
  try {
    if (wati.hellorix) {
      // HelloRix: {{1}}, {{2}}… from the recipient's values; delivered / read / replies come by its webhook (HelloRix → Settings → Webhooks)
      if ((!values.header_url || values.header_url === '-') && wati.media) values.header_url = wati.media
      const sent = await hellorixSend(wati.hellorix, r.phone, c.template, values, { language: c.template_language ?? undefined, reference: `campaign:${c.id}` })
      const { data: log } = await admin.from('whatsapp_logs').insert({ ...logRow, body: sent.text || body || null, status: 'sent', wati_id: sent.id }).select('id').single()
      await admin.from('wa_campaign_recipients').update({ status: 'sent', log_id: log?.id ?? null, sent_at: new Date().toISOString() }).eq('id', r.id)
      if (r.lead_id) await admin.from('lead_messages').insert({ tenant_id: c.tenant_id, lead_id: r.lead_id, channel: 'whatsapp', title: c.template, body: sent.text || body, via: 'campaign' })
      return
    }
    if (wati.interakt) {
      // Interakt: {{1}}, {{2}}… from the recipient's values
      const sent = await interaktSend(wati.interakt, r.phone, c.template, values, `campaign:${c.id}`)
      const { data: log } = await admin.from('whatsapp_logs').insert({ ...logRow, body: sent.text, status: 'sent', wati_id: sent.id }).select('id').single()
      await admin.from('wa_campaign_recipients').update({ status: 'sent', log_id: log?.id ?? null, sent_at: new Date().toISOString() }).eq('id', r.id)
      if (r.lead_id) await admin.from('lead_messages').insert({ tenant_id: c.tenant_id, lead_id: r.lead_id, channel: 'whatsapp', title: c.template, body: sent.text, via: 'campaign' })
      return
    }
    const res = await fetch(`${wati.base}/api/v1/sendTemplateMessage?whatsappNumber=${r.phone}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${wati.token}`, accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ template_name: c.template, broadcast_name: broadcast, parameters }),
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
      const why = out.info ?? out.message ?? out.error
      throw new Error(why ? `WATI: ${String(why)}` : `WATI rejected the message (${res.status}): check +${r.phone} is on WhatsApp.`)
    }
    const { data: log } = await admin
      .from('whatsapp_logs')
      .insert({ ...logRow, status: 'sent', wati_id: out.local_message_id ? String(out.local_message_id) : null })
      .select('id')
      .single()
    await admin.from('wa_campaign_recipients').update({ status: 'sent', log_id: log?.id ?? null, sent_at: new Date().toISOString() }).eq('id', r.id)
    if (r.lead_id) await admin.from('lead_messages').insert({ tenant_id: c.tenant_id, lead_id: r.lead_id, channel: 'whatsapp', title: c.template, body, via: 'campaign' })
  } catch (e) {
    const msg = (e as Error).message.slice(0, 300)
    const { data: log } = await admin.from('whatsapp_logs').insert({ ...logRow, status: 'failed', error: msg }).select('id').single()
    await admin.from('wa_campaign_recipients').update({ status: 'failed', error: msg, log_id: log?.id ?? null, sent_at: new Date().toISOString() }).eq('id', r.id)
  }
}

type WatiItem = { id: string; created: string; statusString: string; failedDetail?: string; eventDescription?: string; eventType?: string }

/** past sends still "sent": WATI's status of that message (same number, same template, sent within 3 minutes) */
async function backfill(admin: SupabaseClient, tenantId: string, after: string) {
  const started = Date.now()
  const wati = await connect(admin, tenantId)
  // Interakt reports delivery by its own webhooks, not a message list
  if (wati.interakt || wati.hellorix) return { updated: 0, note: 'Interakt / HelloRix: not available' }
  const { data: rows } = await admin
    .from('whatsapp_logs')
    .select('id, phone, template, sent_at, wati_ids')
    .eq('tenant_id', tenantId)
    .eq('direction', 'out')
    .eq('status', 'sent')
    .gt('phone', after)
    .order('phone')
    .limit(5000)
  const logs = (rows ?? []) as { id: string; phone: string; template: string | null; sent_at: string; wati_ids: string[] }[]
  const phones = [...new Set(logs.map((l) => l.phone))]
  let i = 0
  let updated = 0
  for (; i < phones.length; i++) {
    if (Date.now() - started > 45_000) break
    const phone = phones[i]
    const mine = logs.filter((l) => l.phone === phone)
    const oldest = Math.min(...mine.map((l) => Date.parse(l.sent_at))) - 86_400_000
    // WATI's messages of this number, newest first, back to a day before our oldest send
    const items: WatiItem[] = []
    for (let page = 1; page <= 20; page++) {
      const res = await fetch(`${wati.base}/api/v1/getMessages/${phone}?pageSize=100&pageNumber=${page}`, { headers: { Authorization: `Bearer ${wati.token}`, accept: 'application/json' } })
      if (!res.ok) break
      const d = await res.json().catch(() => null)
      const list = ((d?.messages?.items ?? []) as WatiItem[]).filter((x) => x && x.created)
      items.push(...list)
      if (list.length < 100 || Date.parse(list[list.length - 1].created) < oldest) break
    }
    const used = new Set<string>()
    for (const l of mine) {
      const t = Date.parse(l.sent_at)
      const tpl = (l.template ?? '').toLowerCase()
      let best: WatiItem | null = null
      for (const x of items) {
        if (used.has(x.id) || !x.statusString || x.eventType === 'message') continue
        const name = (x.eventDescription ?? '').match(/"([^"]+)" template/)?.[1]?.toLowerCase()
        if (tpl && name && name !== tpl) continue
        const gap = Math.abs(Date.parse(x.created) - t)
        if (gap > 180_000) continue
        if (!best || gap < Math.abs(Date.parse(best.created) - t)) best = x
      }
      if (!best) continue
      used.add(best.id)
      const st = best.statusString.toUpperCase()
      const patch =
        st === 'READ'
          ? { status: 'read' }
          : st === 'DELIVERED'
            ? { status: 'delivered' }
            : st === 'FAILED'
              ? { status: 'failed', error: (best.failedDetail || 'WhatsApp couldn’t deliver it').slice(0, 300) }
              : {}
      await admin.from('whatsapp_logs').update({ ...patch, wati_ids: [...new Set([...(l.wati_ids ?? []), best.id])] }).eq('id', l.id)
      if (Object.keys(patch).length) updated++
    }
  }
  return { phones: phones.length, done: i, updated, next: i < phones.length ? (phones[i - 1] ?? after) : null }
}
