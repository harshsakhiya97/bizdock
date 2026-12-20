// wati-webhook: WATI's webhook for a WhatsApp account (POST …/wati-webhook?key=<the account's key>), added in WATI → Webhooks.
// Each WhatsApp account of a workspace has its own key; messages and replies keep their account (whatsapp_logs.account_id).
//
//   a message the customer sent           → a reply in WhatsApp logs (Chats)
//   templateMessageSent                   → WATI's ids (id, wamid, local id) kept on the log of that send
//   sentMessageDELIVERED / sentMessageREAD / templateMessageFailed … → delivered / read time or failure on the log
//     (these carry no number: matched on WATI's ids, else the number inside the wamid and that number's latest send)
//
// HelloRix's WhatsApp events (HelloRix → Settings → Webhooks, the WhatsApp events ticked) are read too, turned into WATI's shape (fromHellorix).
// Interakt's webhook (same URL, Interakt → Settings → Developer Setting) is read too: its events
//   message_received / message_api_delivered / message_api_read / message_api_failed (and the campaign_* ones)
// are turned into WATI's shape first (fromInterakt), so everything below treats both the same.
//
// Always answers 200 (WATI retries otherwise); unknown events are ignored.
//
// In batches: a customer's message goes in at once; every other update is only noted in wati_events (one database
// call, public.wati_event_in, which drops it when the CRM sent that number nothing in 3 days) and worked
// through every minute, in order, by the same function:
//   POST { action: 'process' } + header x-cron-secret (public.workflow_cron_secret()), from the cron wati-events
// which also saves each workspace's "last event received" once. A failed update is tried again (5 tries).
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2.49.4'

const ok = (body: unknown = { ok: true }) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
type Row = Record<string, unknown>
type Log = { id: string; status: string; wati_ids: string[] | null }

/** 98XXXXXXXX / +91 98… → 9198XXXXXXXX */
const waNumber = (raw: unknown) => {
  let d = String(raw ?? '').replace(/\D/g, '')
  if (d.startsWith('00')) d = d.slice(2)
  if (d.length === 11 && d.startsWith('0')) d = d.slice(1)
  if (d.length === 10) d = `91${d}`
  return d.length >= 11 ? d : ''
}
/** the number inside a WhatsApp message id: wamid.<base64 of 0x1C 0x18 <length> <digits> …> */
const wamidNumber = (raw: unknown) => {
  const m = String(raw ?? '').match(/^wamid\.(.+)$/)
  if (!m) return ''
  try {
    const bin = atob(m[1])
    const digits = bin.match(/\d{10,15}/)
    return digits ? waNumber(digits[0]) : ''
  } catch {
    return ''
  }
}
/** WATI times: ISO, or epoch seconds as a string */
const when = (raw: unknown) => {
  const v = String(raw ?? '').trim()
  if (/^\d{9,11}$/.test(v)) return new Date(Number(v) * 1000).toISOString()
  if (/^\d{12,}$/.test(v)) return new Date(Number(v)).toISOString()
  const t = Date.parse(v)
  return Number.isNaN(t) ? new Date().toISOString() : new Date(t).toISOString()
}

const must = (r: { error: { message: string } | null }) => {
  if (r.error) throw new Error(r.error.message)
}
/** an Interakt event in WATI's shape; null = not one we use (e.g. "sent": the log already has Interakt's id) */
const fromInterakt = (b: Row): Row | null => {
  const type = String(b.type ?? '')
  const d = (b.data ?? {}) as Row
  const m = (d.message ?? {}) as Row
  const c = (d.customer ?? {}) as Row
  const waId = String(c.channel_phone_number ?? '') || `${String(c.country_code ?? '').replace(/\D/g, '')}${String(c.phone_number ?? '')}`
  const id = String(m.id ?? '')
  const utc = (v: unknown) => (v ? `${String(v).replace(' ', 'T')}${/Z|[+-]\d\d:?\d\d$/.test(String(v)) ? '' : 'Z'}` : String(b.timestamp ?? ''))
  if (/received/i.test(type)) {
    const text = String(m.message ?? '').trim() || (m.message_content_type ? `[${String(m.message_content_type)}]` : '')
    return { eventType: 'message', waId, text, id, timestamp: utc(m.received_at_utc) }
  }
  if (/_read$/i.test(type)) return { eventType: 'sentMessageREAD', waId, id, timestamp: utc(m.seen_at_utc) }
  if (/_delivered$/i.test(type)) return { eventType: 'sentMessageDELIVERED', waId, id, timestamp: utc(m.delivered_at_utc) }
  if (/_failed$/i.test(type)) return { eventType: 'templateMessageFailed', waId, id, failedDetail: String(m.channel_failure_reason ?? '') || 'WhatsApp couldn’t deliver it', timestamp: utc(b.timestamp) }
  return null
}
/**
 * a HelloRix WhatsApp event in WATI's shape (https://hellorix.ai/developers/whatsapp-api → Webhooks):
 * { event: 'whatsapp.message.sent|delivered|read|failed|replied|button_clicked', occurred_at, data: { send_id, message_id, to, … } }.
 * Our log of the send keeps HelloRix's send id (data.send_id); the customer's number is data.to.
 */
const isHellorix = (b: Row) => typeof b.event === 'string' && /^whatsapp\.message\./.test(String(b.event)) && typeof b.data === 'object' && b.data !== null
const fromHellorix = (b: Row): Row | null => {
  const kind = String(b.event).replace(/^whatsapp\.message\./, '')
  const d = (b.data ?? {}) as Row
  const waId = String(d.to ?? '')
  // a campaign sent in bulk keeps our recipient id as each number's reference (send_id is shared by the whole send)
  const base = { waId, id: String(d.send_id ?? ''), whatsappMessageId: String(d.message_id ?? ''), localMessageId: String(d.reference ?? '') }
  const at = (v: unknown) => String(v ?? b.occurred_at ?? '')
  if (kind === 'sent') return { ...base, eventType: 'templateMessageSent', timestamp: at(d.sent_at) }
  if (kind === 'delivered') return { ...base, eventType: 'sentMessageDELIVERED', timestamp: at(d.delivered_at) }
  if (kind === 'read') return { ...base, eventType: 'sentMessageREAD', timestamp: at(d.read_at) }
  if (kind === 'failed') return { ...base, eventType: 'templateMessageFailed', failedDetail: String(d.error ?? d.reason ?? '') || 'WhatsApp couldn’t deliver it', timestamp: at(null) }
  if (kind === 'replied' || kind === 'button_clicked') {
    const text = kind === 'button_clicked' ? `[Button] ${String(d.button ?? '')}` : String(d.reply_text ?? '').trim() || (d.reply_type ? `[${String(d.reply_type)}]` : '')
    return { eventType: 'message', waId, text, id: String(d.reply_message_id ?? '') || `${String(d.message_id ?? '')}:${kind}:${String(b.id ?? '')}`, timestamp: at(null) }
  }
  return null
}
const isInterakt = (b: Row) => typeof b.type === 'string' && typeof b.data === 'object' && b.data !== null && 'message' in (b.data as Row)

/** a customer's message (goes in at once), else a status update (goes in the batch) */
const isIncoming = (b: Row) => {
  const event = String(b.eventType ?? b.event ?? '').trim()
  return event === 'message' || (b.owner === false && !/^sentMessage|^templateMessage/i.test(event))
}

/** one WATI event → WhatsApp logs */
async function apply(admin: SupabaseClient, tenant: string, b: Row, account: string | null = null) {
  const event = String(b.eventType ?? b.event ?? '').trim()
  const phone = waNumber(b.waId ?? b.whatsappNumber ?? b.phone ?? b.from) || wamidNumber(b.whatsappMessageId)
  const ids = [b.id, b.whatsappMessageId, b.localMessageId, b.messageId].map((x) => String(x ?? '').trim()).filter(Boolean)
  const at = when(b.timestamp ?? b.created)

  /** the log this event is about: by WATI's id, else that number's latest send */
  const findLog = async (maxAgeHours: number) => {
    if (ids.length) {
      const { data } = await admin.from('whatsapp_logs').select('id, status, wati_ids').eq('tenant_id', tenant).in('wati_id', ids).limit(1).maybeSingle()
      if (data) return data as Log
      const { data: d2 } = await admin.from('whatsapp_logs').select('id, status, wati_ids').eq('tenant_id', tenant).overlaps('wati_ids', ids).limit(1).maybeSingle()
      if (d2) return d2 as Log
    }
    if (!phone) return null
    const { data } = await admin
      .from('whatsapp_logs')
      .select('id, status, wati_ids')
      .eq('tenant_id', tenant)
      .eq('phone', phone)
      .eq('direction', 'out')
      .match(account ? { account_id: account } : {})
      // a send whose WATI ids are known (and aren't these) is another message
      .eq('wati_ids', '{}')
      .gte('sent_at', new Date(Date.now() - maxAgeHours * 3_600_000).toISOString())
      .order('sent_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    return (data as Log | null) ?? null
  }
  /** WATI's ids of this message added to the log (so its next events match it exactly) */
  const withIds = (log: Log) => ({ wati_ids: [...new Set([...(log.wati_ids ?? []), ...ids])] })

  // a message from the customer
  const incoming = event === 'message' || (b.owner === false && !/^sentMessage|^templateMessage/i.test(event))
  if (incoming) {
    if (!phone) return
    const { data: lead } = await admin
      .from('leads')
      .select('id')
      .eq('tenant_id', tenant)
      .or(`phone.ilike.%${phone.slice(-10)},whatsapp.ilike.%${phone.slice(-10)}`)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    const text = String(b.text ?? b.finalText ?? (b.data as Row | undefined)?.text ?? '').trim() || (b.type ? `[${String(b.type)}]` : '')
    const { error: ie } = await admin.from('whatsapp_logs').insert({
      tenant_id: tenant,
      account_id: account,
      direction: 'in',
      phone,
      lead_id: lead?.id ?? null,
      body: text,
      source: 'reply',
      status: 'received',
      wati_id: ids[0] ?? null,
      sent_at: at,
    })
    if (ie) throw new Error(ie.message)
    return
  }

  // WATI accepted a template send: keep its ids on our log (by our local id, else that number's latest send without them)
  if (/^templateMessageSent/i.test(event) || /^sessionMessageSent/i.test(event)) {
    if (!ids.length) return
    let log: Log | null = null
    const { data: exact } = await admin.from('whatsapp_logs').select('id, status, wati_ids').eq('tenant_id', tenant).in('wati_id', ids).limit(1).maybeSingle()
    log = (exact as Log | null) ?? null
    if (!log && phone) {
      const { data } = await admin
        .from('whatsapp_logs')
        .select('id, status, wati_ids')
        .eq('tenant_id', tenant)
        .eq('phone', phone)
        .eq('direction', 'out')
        .match(account ? { account_id: account } : {})
        .eq('wati_ids', '{}')
        .gte('sent_at', new Date(Date.now() - 15 * 60_000).toISOString())
        .order('sent_at', { ascending: false })
        .limit(1)
        .maybeSingle()
      log = (data as Log | null) ?? null
    }
    if (log) must(await admin.from('whatsapp_logs').update(withIds(log)).eq('id', log.id))
    return
  }

  const status = String(b.statusString ?? '').toUpperCase()
  const kind = /READ/i.test(event) || status === 'READ' ? 'read' : /DELIVERED/i.test(event) || status === 'DELIVERED' ? 'delivered' : /FAIL/i.test(event) || status === 'FAILED' ? 'failed' : ''
  if (!kind) return
  const log = await findLog(72)
  if (!log) return
  if (kind === 'read') must(await admin.from('whatsapp_logs').update({ status: 'read', read_at: at, ...withIds(log) }).eq('id', log.id))
  else if (kind === 'delivered') must(await admin.from('whatsapp_logs').update({ ...(log.status === 'read' ? {} : { status: 'delivered' }), delivered_at: at, ...withIds(log) }).eq('id', log.id))
  else
    must(
      await admin
        .from('whatsapp_logs')
        .update({ ...withIds(log), status: 'failed', error: String(b.failedDetail ?? b.failedCode ?? b.error ?? 'WhatsApp couldn’t deliver it').slice(0, 300) })
        .eq('id', log.id),
    )
}

// the workspace and WhatsApp account of a webhook key (kept for 5 minutes in this instance: a burst reads it once).
// Each account has its own key (wa_account_hooks); the first, older URL (whatsapp_hooks) stays on its account.
type Hook = { tenant: string; account: string | null; legacy: boolean }
const hooks = new Map<string, { hook: Hook | null; at: number }>()
async function hookOf(admin: SupabaseClient, key: string): Promise<Hook | null> {
  const hit = hooks.get(key)
  if (hit && Date.now() - hit.at < 300_000) return hit.hook
  let hook: Hook | null = null
  const { data: a } = await admin.from('wa_account_hooks').select('tenant_id, integration_id').eq('key', key).maybeSingle()
  if (a) hook = { tenant: String(a.tenant_id), account: String(a.integration_id), legacy: false }
  else {
    const { data } = await admin.from('whatsapp_hooks').select('tenant_id, integration_id').eq('key', key).maybeSingle()
    if (data) hook = { tenant: String(data.tenant_id), account: data.integration_id ? String(data.integration_id) : null, legacy: true }
  }
  hooks.set(key, { hook, at: Date.now() })
  return hook
}
/** "last event received" (System Connections) of an account's webhook */
const touched = (admin: SupabaseClient, account: string | null, tenant: string, at: string) =>
  account
    ? Promise.all([
        admin.from('wa_account_hooks').update({ last_event_at: at }).eq('integration_id', account),
        admin.from('whatsapp_hooks').update({ last_event_at: at }).eq('integration_id', account),
      ])
    : admin.from('whatsapp_hooks').update({ last_event_at: at }).eq('tenant_id', tenant)

/** every minute: the waiting events, oldest first, for up to ~45 s */
async function processQueue(admin: SupabaseClient) {
  const until = Date.now() + 45_000
  let done = 0
  let failed = 0
  const last = new Map<string, string>()
  while (Date.now() < until) {
    const { data: rows, error } = await admin.from('wati_events').select('id, tenant_id, account_id, payload, received_at, tries').is('processed_at', null).lt('tries', 5).order('id').limit(200)
    if (error) throw new Error(error.message)
    if (!rows?.length) break
    const doneIds: number[] = []
    for (const r of rows as { id: number; tenant_id: string; account_id: string | null; payload: Row; received_at: string; tries: number }[]) {
      if (Date.now() >= until) break
      try {
        await apply(admin, r.tenant_id, r.payload, r.account_id)
        doneIds.push(r.id)
        done++
      } catch (e) {
        failed++
        await admin.from('wati_events').update({ tries: r.tries + 1, error: (e as Error).message.slice(0, 300) }).eq('id', r.id)
      }
      const k = `${r.tenant_id}|${r.account_id ?? ''}`
      if (!last.has(k) || last.get(k)! < r.received_at) last.set(k, r.received_at)
    }
    if (doneIds.length) must(await admin.from('wati_events').update({ processed_at: new Date().toISOString(), error: null }).in('id', doneIds))
    if (rows.length < 200) break
  }
  // "last event received" (System Connections): once per account
  for (const [k, at] of last) {
    const [t, acc] = k.split('|')
    await touched(admin, acc || null, t, at)
  }
  return { done, failed }
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return ok({ ok: true, note: 'Use POST' })
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })

  // the cron: work through the batch
  const cron = req.headers.get('x-cron-secret')
  if (cron) {
    const { data: secret } = await admin.rpc('workflow_cron_secret')
    if (!secret || cron !== secret) return new Response(JSON.stringify({ error: 'Not allowed' }), { status: 401 })
    try {
      return ok({ ok: true, ...(await processQueue(admin)) })
    } catch (e) {
      return ok({ ok: false, error: (e as Error).message })
    }
  }

  const key = new URL(req.url).searchParams.get('key') ?? ''
  if (!/^[a-f0-9]{20,64}$/.test(key)) return ok({ ok: false, error: 'Bad key' })

  let b: Row
  try {
    b = await req.json()
  } catch {
    return ok({ ok: false, error: 'Send JSON' })
  }

  if (isHellorix(b)) {
    const w = fromHellorix(b)
    if (!w) return ok({ ok: true, ignored: String(b.event) })
    b = w
  } else if (isInterakt(b)) {
    const w = fromInterakt(b)
    if (!w) {
      const h = await hookOf(admin, key)
      if (h) await touched(admin, h.account, h.tenant, new Date().toISOString())
      return ok({ ok: true, ignored: String(b.type) })
    }
    b = w
  }

  // a status event (sent / delivered / read / failed): one database call — key → workspace and the insert together,
  // and dropped when the CRM didn't send that number a WhatsApp in the last 3 days (a broadcast from WATI itself: nothing to update)
  if (!isIncoming(b)) {
    const phone = waNumber(b.waId ?? b.whatsappNumber ?? b.phone ?? b.from) || wamidNumber(b.whatsappMessageId)
    const { data, error } = await admin.rpc('wati_event_in', { p_key: key, p_payload: b, p_phone: phone || null })
    return ok(error ? { ok: false, error: error.message } : { ok: data !== 'unknown', [String(data)]: true })
  }

  const hook = await hookOf(admin, key)
  if (!hook) return ok({ ok: false, error: 'Unknown key' })
  const tenant = hook.tenant

  if (isIncoming(b)) {
    // a customer's message: in at once; "last event received" at most once a minute
    try {
      await apply(admin, tenant, b, hook.account)
    } catch {
      // kept for the batch to try again
      await admin.from('wati_events').insert({ tenant_id: tenant, account_id: hook.account, payload: b })
      return ok()
    }
    const now = new Date()
    const since = new Date(now.getTime() - 60_000).toISOString()
    const recent = `last_event_at.is.null,last_event_at.lt.${since}`
    if (hook.account) {
      await admin.from('wa_account_hooks').update({ last_event_at: now.toISOString() }).eq('integration_id', hook.account).or(recent)
      await admin.from('whatsapp_hooks').update({ last_event_at: now.toISOString() }).eq('integration_id', hook.account).or(recent)
    } else await admin.from('whatsapp_hooks').update({ last_event_at: now.toISOString() }).eq('tenant_id', tenant).or(recent)
    return ok()
  }
  return ok()
})
