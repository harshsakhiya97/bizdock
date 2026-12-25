// whatsapp-templates: the workspace's WhatsApp message templates, through its own WhatsApp provider.
//
// Every action takes an optional account_id (System Connections → WhatsApp account); none = the default account.
//
//   POST { tenant_id, account_id, action: 'number' }            → { number }  (WATI / HelloRix: read the number, save it on the account)
//   POST { tenant_id, action: 'credits' }                       → { credit, free_left, currency, … }  (WATI wallet)
//   POST { tenant_id, action: 'list' }                          → { templates: [...] }
//   POST { tenant_id, action: 'create', template: {...WATI body} } → { ok, result }
//   POST { tenant_id, action: 'delete', waba_id, name, language }  → { ok }
//   POST { tenant_id, action: 'send', phone, template, params, body?, lead_id? }  → { ok }  (WhatsApp logs → Chats; kept in the logs)
//   POST { tenant_id, action: 'text', phone, text, lead_id? }  → { ok }  a free reply, only within 24 hours of the person's last message
//
// Who may do what is checked with the CALLER's token (public.wa_can): list = any member of the workspace,
// send = WhatsApp chats / campaigns or System Connections, create / delete = WhatsApp templates or System Connections.
// The provider keys are then read on the server and never reach the browser.
// Providers: WATI, Interakt and HelloRix (HelloRix: templates only, made in HelloRix; Dovesoft / AiSensy / Meta answer "not supported yet").
import { createClient } from 'npm:@supabase/supabase-js@2.49.4'
import { interaktCreate, interaktList, interaktSend, interaktText } from '../_shared/interakt.ts'
import { waAccount, type WaAccount } from '../_shared/wa_account.ts'
import { hellorix, hellorixList, hellorixSend } from '../_shared/hellorix_wa.ts'
import { templateMedia } from '../_shared/template_media.ts'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
const fail = (message: string, status = 400) => json({ error: message }, status)

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return fail('Use POST', 405)

  const asCaller = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } },
  })
  const { data: me } = await asCaller.auth.getUser()
  if (!me.user) return fail('Please log in again.', 401)

  let body: Record<string, unknown>
  try {
    body = await req.json()
  } catch {
    return fail('Bad request')
  }
  const tenantId = String(body.tenant_id ?? '')
  if (!tenantId) return fail('Missing workspace')

  const what = body.action === 'list' || body.action === 'credits' ? 'list' : body.action === 'number' ? 'manage' : body.action === 'send' || body.action === 'text' ? 'send' : 'manage'
  const { data: allowed } = await asCaller.rpc('wa_can', { p_tenant: tenantId, p_what: what })
  if (!allowed) return fail(what === 'send' ? 'Your role can’t send WhatsApp messages.' : 'Your role can’t change WhatsApp templates.', 403)

  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })
  // the account picked in the app (account_id), else the workspace's default WhatsApp account
  let row: WaAccount
  try {
    row = await waAccount(admin, tenantId, body.account_id)
  } catch (e) {
    return fail((e as Error).message, 404)
  }
  const cfg = row.cfg

  // the account's WhatsApp number, read from the provider (WATI / HelloRix) and saved on the account (shown in BizDock;
  // HelloRix also sends from it). Interakt has no API for it: typed in the account's settings.
  if (body.action === 'number') {
    try {
      const found = await providerNumber(cfg)
      if (!found) return json({ number: null })
      const { data: cur } = await admin.from('integrations').select('config').eq('id', row.id).single()
      await admin.from('integrations').update({ config: { ...(cur?.config ?? {}), business_number: found, number_from: 'provider' } }).eq('id', row.id)
      return json({ number: found })
    } catch (e) {
      return fail((e as Error).message, 502)
    }
  }

  // a free text reply: WhatsApp allows it only within 24 hours of the person's last message (the "customer service window")
  if (body.action === 'text') {
    let to = String(body.phone ?? '').replace(/\D/g, '')
    if (to.startsWith('00')) to = to.slice(2)
    if (to.length === 11 && to.startsWith('0')) to = to.slice(1)
    if (to.length === 10) to = `91${to}`
    if (to.length < 11) return fail('Not a valid WhatsApp number.')
    const text = String(body.text ?? '').trim()
    if (!text) return fail('Type a message.')
    if (text.length > 4096) return fail('That message is too long (4,096 characters at most).')
    const { data: lastIn } = await admin
      .from('whatsapp_logs')
      .select('sent_at')
      .eq('tenant_id', tenantId)
      .eq('direction', 'in')
      .eq('account_id', row.id)
      .like('phone', `%${to.slice(-10)}`)
      .order('sent_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    if (!lastIn || Date.now() - new Date(String(lastIn.sent_at)).getTime() > 24 * 3_600_000)
      return fail('The 24-hour window is closed: they haven’t written in the last 24 hours. Send an approved template instead.')
    const { data: member } = await admin.from('tenant_members').select('id').eq('tenant_id', tenantId).eq('user_id', me.user.id).maybeSingle()
    const leadId = typeof body.lead_id === 'string' && body.lead_id ? body.lead_id : null
    const log = { tenant_id: tenantId, account_id: row.id, direction: 'out', phone: to, lead_id: leadId, template: null, body: text, source: 'app', sent_by: member?.id ?? null }
    try {
      let id: string | null = null
      if (cfg.vendor === 'hellorix') return fail('HelloRix sends approved templates only: pick a template to reply.')
      if (cfg.vendor === 'interakt') id = (await interaktText(cfg, to, text)).id
      else if (cfg.vendor === 'wati') {
        const base = (cfg.api_endpoint ?? '').trim().replace(/\/+$/, '').replace(/\/api\/v\d.*$/, '')
        const token = (cfg.access_token ?? '').trim().replace(/^Bearer\s+/i, '')
        const res = await fetch(`${base}/api/v1/sendSessionMessage/${to}?messageText=${encodeURIComponent(text)}`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, accept: 'application/json' } })
        const d = (await res.json().catch(() => ({}))) as Record<string, unknown>
        if (!res.ok || d.result === false) throw new Error(String(d.info ?? d.message ?? `WATI didn't send it (error ${res.status}).`))
        const m = (d.message ?? {}) as Record<string, unknown>
        id = m.whatsappMessageId ? String(m.whatsappMessageId) : m.id ? String(m.id) : null
      } else return fail('Replies from this WhatsApp provider aren’t supported yet.')
      await admin.from('whatsapp_logs').insert({ ...log, status: 'sent', wati_id: id })
      if (leadId) await admin.from('lead_messages').insert({ tenant_id: tenantId, lead_id: leadId, channel: 'whatsapp', title: 'Reply', body: text, via: 'app' })
      return json({ ok: true })
    } catch (e) {
      await admin.from('whatsapp_logs').insert({ ...log, status: 'failed', error: (e as Error).message.slice(0, 300) })
      return fail((e as Error).message ?? 'Something went wrong', 502)
    }
  }
  if (cfg.vendor === 'hellorix') {
    try {
      switch (body.action) {
        case 'credits':
          return fail('See the balance in HelloRix.')
        case 'list':
          return json({ templates: await hellorixList(cfg) })
        case 'create':
          return fail('Make this template in HelloRix (WhatsApp → Templates). It shows here once made.')
        case 'delete':
          return fail('Delete this template in HelloRix. It disappears here on the next refresh.')
        case 'send': {
          const template = String(body.template ?? '').trim()
          if (!template) return fail('Pick a template.')
          const params = Object.fromEntries(Object.entries((body.params ?? {}) as Record<string, unknown>).map(([k, v]) => [k, String(v ?? '').trim()]))
          // no header file given: the template's own (Replace image / video, else its sample)
          if (!params.header_url) {
            const media = await templateMedia(admin, tenantId, row.id, template)
            if (media) params.header_url = media
          }
          const { data: member } = await admin.from('tenant_members').select('id').eq('tenant_id', tenantId).eq('user_id', me.user.id).maybeSingle()
          const leadId = typeof body.lead_id === 'string' && body.lead_id ? body.lead_id : null
          let to = String(body.phone ?? '').replace(/\D/g, '')
          if (to.length === 10) to = `91${to}`
          const log = { tenant_id: tenantId, account_id: row.id, direction: 'out', phone: to, lead_id: leadId, template, params, source: 'app', sent_by: member?.id ?? null }
          try {
            const r = await hellorixSend(cfg, to, template, params, { reference: leadId ?? undefined })
            await admin.from('whatsapp_logs').insert({ ...log, body: r.text || String(body.body ?? '') || null, status: 'sent', wati_id: r.id })
            if (leadId) await admin.from('lead_messages').insert({ tenant_id: tenantId, lead_id: leadId, channel: 'whatsapp', title: template, body: r.text, via: 'app' })
            return json({ ok: true })
          } catch (e) {
            await admin.from('whatsapp_logs').insert({ ...log, body: null, status: 'failed', error: (e as Error).message.slice(0, 300) })
            throw e
          }
        }
        default:
          return fail('Unknown action')
      }
    } catch (e) {
      return fail((e as Error).message ?? 'Something went wrong', 502)
    }
  }
  if (cfg.vendor === 'interakt') {
    try {
      switch (body.action) {
        case 'list':
          return json({ templates: await interaktList(cfg) })
        case 'create': {
          const t = body.template as Record<string, unknown> | undefined
          if (!t?.elementName || !t.body) return fail('Template name and body are required.')
          const r = await interaktCreate(cfg, t)
          console.log('interakt create', t.elementName, JSON.stringify(r).slice(0, 2000))
          return json({ ok: true, result: r })
        }
        case 'delete':
          return fail('Delete this template in Interakt (Templates). It disappears here on the next refresh.')
        case 'send': {
          const template = String(body.template ?? '').trim()
          if (!template) return fail('Pick a template.')
          const params = Object.fromEntries(Object.entries((body.params ?? {}) as Record<string, unknown>).map(([k, v]) => [k, String(v ?? '').trim()]))
          const { data: member } = await admin.from('tenant_members').select('id').eq('tenant_id', tenantId).eq('user_id', me.user.id).maybeSingle()
          const leadId = typeof body.lead_id === 'string' && body.lead_id ? body.lead_id : null
          const to = String(body.phone ?? '').replace(/\D/g, '')
          const log = { tenant_id: tenantId, account_id: row.id, direction: 'out', phone: to, lead_id: leadId, template, params, source: 'app', sent_by: member?.id ?? null }
          try {
            const r = await interaktSend(cfg, to, template, params, leadId ?? undefined)
            await admin.from('whatsapp_logs').insert({ ...log, body: r.text, status: 'sent', wati_id: r.id })
            if (leadId) await admin.from('lead_messages').insert({ tenant_id: tenantId, lead_id: leadId, channel: 'whatsapp', title: template, body: r.text, via: 'app' })
            return json({ ok: true })
          } catch (e) {
            await admin.from('whatsapp_logs').insert({ ...log, body: null, status: 'failed', error: (e as Error).message.slice(0, 300) })
            throw e
          }
        }
        default:
          return fail('Unknown action')
      }
    } catch (e) {
      return fail((e as Error).message ?? 'Something went wrong', 502)
    }
  }
  if (cfg.vendor !== 'wati') return fail('Templates from this WhatsApp provider aren’t supported yet.')

  // "https://live-mt-server.wati.io/123456" (+ optional trailing slash / path) → base for v1/v2 calls
  const base = (cfg.api_endpoint ?? '').trim().replace(/\/+$/, '').replace(/\/api\/v\d.*$/, '')
  const token = (cfg.access_token ?? '').trim().replace(/^Bearer\s+/i, '')
  if (!/^https:\/\/[^/]+\/\w+/.test(base) || !token) return fail('The WATI API endpoint or access token is missing. Check System Connections.')

  /** WATI's own words for a refusal: its message / result / errors, else its whole reply (shortened) */
  const reason = (data: unknown): string | null => {
    if (data == null) return null
    if (typeof data === 'string') return data.slice(0, 500) || null
    const d = data as Record<string, unknown>
    // Meta's own explanation, passed on by WATI: { error: { error_user_title, error_user_msg } }
    const meta = (d.error ?? {}) as Record<string, unknown>
    if (typeof meta === 'object' && (meta.error_user_title || meta.error_user_msg))
      return [meta.error_user_title, meta.error_user_msg].filter(Boolean).join(': ').slice(0, 500)
    const pick = (v: unknown): string | null =>
      typeof v === 'string' && v.trim()
        ? v.trim()
        : Array.isArray(v) && v.length
          ? v.map((x) => (typeof x === 'string' ? x : (x as Record<string, unknown>)?.message ?? (x as Record<string, unknown>)?.description ?? JSON.stringify(x))).join('; ')
          : v && typeof v === 'object' && !Array.isArray(v)
            ? pick((v as Record<string, unknown>).message) ?? pick((v as Record<string, unknown>).feedback) ?? pick((v as Record<string, unknown>).error)
            : null
    const found = pick(d.message) ?? pick(d.result) ?? pick(d.info) ?? pick(d.error) ?? pick(d.errors) ?? pick(d.title) ?? pick(d.raw)
    if (found && !/^(false|true)$/i.test(found)) return found.slice(0, 500)
    const all = JSON.stringify(d)
    return all && all !== '{}' ? `WATI replied: ${all.slice(0, 400)}` : null
  }

  const wati = async (method: string, path: string, payload?: unknown) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, accept: 'application/json', ...(payload ? { 'content-type': 'application/json' } : {}) },
      body: payload ? JSON.stringify(payload) : undefined,
    })
    const text = await res.text()
    let data: unknown = null
    try {
      data = text ? JSON.parse(text) : null
    } catch {
      data = { raw: text.slice(0, 500) }
    }
    if (res.status === 401 || res.status === 403)
      throw new Error('WATI refused the access token (check the token and that it has template permissions).')
    if (!res.ok) throw new Error(reason(data) ?? `WATI error ${res.status}`)
    return data as Record<string, unknown>
  }

  try {
    switch (body.action) {
      case 'credits': {
        // System Connections → WhatsApp · WATI: the wallet balance and the free conversations left this month
        // (v3 API: no tenantId in the path, so the host only)
        const res = await fetch(`${new URL(base).origin}/api/ext/v3/account/credits`, { headers: { Authorization: `Bearer ${token}`, accept: 'application/json' } })
        const text = await res.text()
        let d: Record<string, unknown> = {}
        try {
          d = text ? JSON.parse(text) : {}
        } catch {
          /* not JSON */
        }
        if (res.status === 401 || res.status === 403) return fail('WATI didn’t allow reading the balance with this token (it needs the api or account read permission).')
        if (!res.ok) return fail(reason(d) ?? `WATI error ${res.status}`)
        // saved for the Owner dashboard's low-balance alert (also refreshed every 30 min by the database)
        await admin.from('wa_account_balance').upsert({
          integration_id: row.id,
          tenant_id: tenantId,
          credit: Number(d.credit ?? 0),
          currency: String(d.currency ?? 'INR'),
          free_left: d.remaining_free_conversations_count == null ? null : Number(d.remaining_free_conversations_count),
          checked_at: new Date().toISOString(),
          error: null,
        })
        return json({
          credit: Number(d.credit ?? 0),
          welcome_credit: Number(d.welcome_credit ?? 0),
          free_left: d.remaining_free_conversations_count == null ? null : Number(d.remaining_free_conversations_count),
          currency: String(d.currency ?? 'INR'),
          auto_charge: !!d.auto_charge_enabled,
        })
      }
      case 'list': {
        // all pages (100 per page, at most 10 pages)
        const all: unknown[] = []
        for (let page = 1; page <= 10; page++) {
          const d = await wati('GET', `/api/v2/getMessageTemplates?pageSize=100&pageNumber=${page}`)
          const items = (d.messageTemplates as unknown[]) ?? []
          all.push(...items)
          const link = d.link as { total?: number } | undefined
          if (!items.length || !link?.total || all.length >= link.total) break
        }
        return json({ templates: all })
      }
      case 'create': {
        const t = body.template as Record<string, unknown> | undefined
        if (!t?.elementName || !t.body) return fail('Template name and body are required.')
        const d = await wati('POST', '/api/v1/whatsApp/templates', t)
        // kept in the function logs, to see what WATI said
        console.log('wati create', t.elementName, JSON.stringify(d).slice(0, 2000))
        if (d.ok === false) return fail(`WATI did not accept the template: ${reason(d) ?? 'no reason given'}`)
        return json({ ok: true, result: d.result ?? null })
      }
      case 'delete': {
        const waba = String(body.waba_id ?? ''), name = String(body.name ?? ''), lang = String(body.language ?? '')
        if (!waba || !name || !lang) return fail('This template can’t be deleted from here (no WhatsApp account ID). Delete it in WATI.')
        const d = await wati('DELETE', `/api/v1/whatsApp/templates/${encodeURIComponent(waba)}/${encodeURIComponent(name)}/${encodeURIComponent(lang)}`)
        if (d?.ok === false) return fail(`Delete failed: ${reason(d) ?? 'no reason given'}`)
        return json({ ok: true })
      }
      case 'send': {
        // a template to one number (WhatsApp logs → Chats), kept in the logs
        let to = String(body.phone ?? '').replace(/\D/g, '')
        if (to.startsWith('00')) to = to.slice(2)
        if (to.length === 11 && to.startsWith('0')) to = to.slice(1)
        if (to.length === 10) to = `91${to}`
        if (to.length < 11) return fail('Not a valid WhatsApp number.')
        const template = String(body.template ?? '').trim()
        if (!template) return fail('Pick a template.')
        const params = Object.entries((body.params ?? {}) as Record<string, unknown>).map(([name, value]) => ({ name, value: String(value ?? '').trim() || '-' }))
        const { data: member } = await admin.from('tenant_members').select('id').eq('tenant_id', tenantId).eq('user_id', me.user.id).maybeSingle()
        const leadId = typeof body.lead_id === 'string' && body.lead_id ? body.lead_id : null
        const text = String(body.body ?? '').replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (m, k) => params.find((x) => x.name === k)?.value ?? m)
        const log = { tenant_id: tenantId, account_id: row.id, direction: 'out', phone: to, lead_id: leadId, template, body: text || null, params: Object.fromEntries(params.map((x) => [x.name, x.value])), source: 'app', sent_by: member?.id ?? null }
        try {
          const d = await wati('POST', `/api/v1/sendTemplateMessage?whatsappNumber=${to}`, { template_name: template, broadcast_name: 'bizdock_chat', parameters: params })
          if (d.result === false) throw new Error(reason(d) ?? `WATI didn't send it: check the template is approved and +${to} is on WhatsApp.`)
          await admin.from('whatsapp_logs').insert({ ...log, status: 'sent', wati_id: d.local_message_id ? String(d.local_message_id) : null })
          if (leadId) await admin.from('lead_messages').insert({ tenant_id: tenantId, lead_id: leadId, channel: 'whatsapp', title: template, body: text, via: 'app' })
          return json({ ok: true })
        } catch (e) {
          await admin.from('whatsapp_logs').insert({ ...log, status: 'failed', error: (e as Error).message.slice(0, 300) })
          throw e
        }
      }
      default:
        return fail('Unknown action')
    }
  } catch (e) {
    return fail((e as Error).message ?? 'Something went wrong', 502)
  }
})

/** the first usable WhatsApp number of the account at its provider ('+919876543210'), or null */
async function providerNumber(cfg: Record<string, string>): Promise<string | null> {
  const pickNumber = (o: Record<string, unknown>) => {
    for (const k of ['display_phone_number', 'displayPhoneNumber', 'phoneNumber', 'phone_number', 'number', 'phone', 'whatsappNumber', 'wa_number']) {
      const v = String(o[k] ?? '').trim()
      const d = v.replace(/\D/g, '')
      if (d.length >= 10) return v.startsWith('+') ? `+${d}` : d.length === 10 ? `+91${d}` : `+${d}`
    }
    return null
  }
  const listOf = (d: unknown): Record<string, unknown>[] => {
    if (Array.isArray(d)) return d as Record<string, unknown>[]
    const o = (d ?? {}) as Record<string, unknown>
    for (const k of ['numbers', 'phoneNumbers', 'phone_numbers', 'result', 'data', 'items']) {
      const v = o[k]
      if (Array.isArray(v)) return v as Record<string, unknown>[]
      if (v && typeof v === 'object') {
        const inner = listOf(v)
        if (inner.length) return inner
      }
    }
    return []
  }
  if (cfg.vendor === 'hellorix') {
    const d = await hellorix(cfg, 'POST', '/whatsapp', { action: 'numbers' })
    const list = listOf(d)
    const usable = list.filter((n) => n.usable !== false)
    for (const n of [...usable, ...list]) {
      const p = pickNumber(n)
      if (p) return p
    }
    return null
  }
  if (cfg.vendor === 'wati') {
    const base = (cfg.api_endpoint ?? '').trim().replace(/\/+$/, '').replace(/\/api\/v\d.*$/, '')
    const token = (cfg.access_token ?? '').trim().replace(/^Bearer\s+/i, '')
    if (!/^https:\/\/[^/]+\/\w+/.test(base) || !token) throw new Error('The WATI API endpoint or access token is missing.')
    const res = await fetch(`${base}/api/v1/whatsApp/phoneNumbers`, { headers: { Authorization: `Bearer ${token}`, accept: 'application/json' } })
    if (res.status === 401 || res.status === 403) throw new Error('WATI refused the access token.')
    if (!res.ok) return null
    const d = await res.json().catch(() => null)
    for (const n of listOf(d)) {
      const p = pickNumber(n)
      if (p) return p
    }
    return null
  }
  return null
}
