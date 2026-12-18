// hellorix-template-create: makes a WhatsApp template in a HelloRix account from BizDock's New template page
// and submits it to WhatsApp for approval (HelloRix: POST /whatsapp/templates; the API key needs templates.manage).
//
//   POST { tenant_id, account_id, template: {...the page's template, WATI-shaped} } → { ok, template } | { error, problems }
//
// The page names its variables ({{name}}); HelloRix numbers them: they become {{1}}, {{2}}… in the order they come
// in the message, with the page's samples as the examples. A URL button may end in one variable.
// Who may: the caller's token (public.wa_can 'manage' = WhatsApp templates or System Connections).
import { createClient } from 'npm:@supabase/supabase-js@2.49.4'

const API = 'https://app.hellorix.ai/api/external/v1'
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
const fail = (message: string, status = 400, extra: Record<string, unknown> = {}) => json({ error: message, ...extra }, status)
type T = Record<string, unknown>
const VAR = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return fail('Use POST', 405)
  const asCaller = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } },
  })
  const { data: me } = await asCaller.auth.getUser()
  if (!me.user) return fail('Please log in again.', 401)
  const body = (await req.json().catch(() => ({}))) as { tenant_id?: string; account_id?: string; template?: T }
  const tenantId = String(body.tenant_id ?? '')
  if (!tenantId || !body.account_id || !body.template) return fail('Missing workspace, account or template')
  const { data: allowed } = await asCaller.rpc('wa_can', { p_tenant: tenantId, p_what: 'manage' })
  if (!allowed) return fail('Your role can’t change WhatsApp templates.', 403)

  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })
  const { data: acc } = await admin.from('integrations').select('config, is_enabled').eq('id', body.account_id).eq('tenant_id', tenantId).eq('provider', 'whatsapp').maybeSingle()
  const cfg = (acc?.config ?? {}) as Record<string, string>
  if (cfg.vendor !== 'hellorix') return fail('That WhatsApp account is not a HelloRix account.')
  const key = String(cfg.api_key ?? '').trim().replace(/^Bearer\s+/i, '')
  if (!key) return fail('The HelloRix API key is missing (System Connections → WhatsApp).')

  // ---- the page's template → HelloRix's create body ----
  const t = body.template
  const text = String(t.body ?? '').trim()
  const samples = Object.fromEntries(((t.customParams as { paramName: string; paramValue: string }[] | undefined) ?? []).map((p) => [p.paramName, String(p.paramValue ?? '')]))
  // the message's variables in order → 1, 2, 3…
  const order: string[] = []
  for (const m of text.matchAll(VAR)) if (!order.includes(m[1])) order.push(m[1])
  const num = (name: string) => String(order.indexOf(name) + 1)
  const outBody = text.replace(VAR, (_m, n: string) => `{{${num(n)}}}`)
  const examples = order.map((n) => samples[n] ?? '')

  const h = (t.header ?? {}) as T
  const ht = String(h.type ?? 'none').toLowerCase()
  const header = ht === 'text' && String(h.text ?? '').trim() ? String(h.text).trim() : ['image', 'video', 'document'].includes(ht) && String(h.link ?? '').trim() ? { type: ht, media_url: String(h.link).trim() } : undefined
  if (['image', 'video', 'document'].includes(ht) && !header) return fail(`Add the header ${ht} (a sample file) — WhatsApp needs it to review the template.`)

  const buttons = ((t.buttons as { type: string; parameter: Record<string, string> }[] | undefined) ?? []).map((b) => {
    const p = b.parameter ?? {}
    if (b.type === 'url') {
      const url = String(p.url ?? '').trim()
      const v = [...url.matchAll(VAR)][0]?.[1]
      if (!v) return { type: 'url', text: p.text, url }
      return { type: 'url', text: p.text, url: url.replace(VAR, '{{1}}'), example: url.replace(VAR, samples[v] || 'example') }
    }
    if (b.type === 'call') return { type: 'phone_number', text: p.text, phone_number: p.phoneNumber }
    if (b.type === 'copy_offer_code') return { type: 'copy_code', example: p.copyOfferCode }
    return { type: 'quick_reply', text: p.text }
  })

  const payload: T = {
    name: String(t.elementName ?? '').trim(),
    category: String(t.category ?? 'UTILITY').toUpperCase(),
    language: String(t.language ?? 'en'),
    body: outBody,
    ...(examples.length ? { examples } : {}),
    ...(header ? { header } : {}),
    ...(String(t.footer ?? '').trim() ? { footer: String(t.footer).trim() } : {}),
    ...(buttons.length ? { buttons } : {}),
  }

  const res = await fetch(`${API}/whatsapp/templates`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  })
  const out = (await res.json().catch(() => ({}))) as T
  if (res.ok) return json({ ok: true, template: out })
  if (res.status === 401) return fail('HelloRix refused the API key (HelloRix → Settings → API keys).', 401)
  if (res.status === 403) return fail('This HelloRix API key can’t make templates: in HelloRix → Settings → API keys, give it templates.manage and switch on “Create WhatsApp templates”.', 403)
  const problems = Array.isArray(out.problems) ? (out.problems as unknown[]).map((x) => (typeof x === 'string' ? x : String((x as T)?.message ?? JSON.stringify(x)))) : []
  const msg = String((out.error as T | undefined)?.message ?? out.message ?? (typeof out.error === 'string' ? out.error : '') ?? '') || `HelloRix error ${res.status}`
  return fail(problems.length ? `HelloRix: ${problems.join(' · ')}` : `HelloRix: ${msg}`, 422, { problems })
})
