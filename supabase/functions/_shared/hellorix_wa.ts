// HelloRix WhatsApp (https://hellorix.ai/developers/whatsapp-api): templates and template sends, shaped like WATI's so
// the app treats every provider the same.
// Auth: an API key (hlx_live_…, HelloRix → Settings → API keys) with broadcasts.send / broadcasts.view, sent as Bearer.
// HelloRix sends approved templates only (no free text replies), and templates are made in HelloRix itself.
// Variables are positional ({{1}}, {{2}}…): sent as { "1": "…", "2": "…" }.
const API = 'https://app.hellorix.ai/api/external/v1'

export type Cfg = Record<string, string>
type T = Record<string, unknown>

export function hellorixKey(cfg: Cfg) {
  const key = String(cfg.api_key ?? '').trim().replace(/^Bearer\s+/i, '')
  if (!key) throw new Error('The HelloRix API key is missing (System Connections → WhatsApp).')
  return key
}

const ERR: Record<string, string> = {
  template_not_found: 'HelloRix has no template with this name.',
  template_not_approved: 'This template isn’t approved yet in HelloRix.',
  personal_number_not_allowed: 'This WhatsApp number is a personal number in HelloRix: pick a Business API number.',
  business_api_number_required: 'HelloRix has no WhatsApp Business API number connected to send from.',
  too_many_recipients: 'Too many numbers in one send (1,000 at most).',
  media_required: 'This template needs an image / video / document, and HelloRix has no sample for it.',
  invalid_phone: 'Not a valid WhatsApp number.',
}

/** HelloRix's own words for a refusal */
function why(d: unknown, status: number) {
  if (d && typeof d === 'object') {
    const o = d as T
    // a send refused for its one recipient: HelloRix gives the reason there ("media_required", "invalid_phone"…)
    const r = ((o.recipients as T[] | undefined) ?? []).find((x) => x?.reason)
    if (r) return ERR[String(r.reason)] ?? `HelloRix didn’t send it: ${String(r.reason)}`
    const code = String((o.error as T | undefined)?.code ?? o.code ?? (typeof o.error === 'string' ? o.error : '') ?? '')
    if (ERR[code]) return ERR[code]
    const m = (o.error as T | undefined)?.message ?? o.message ?? o.detail ?? o.error
    if (m) return typeof m === 'string' ? m : JSON.stringify(m).slice(0, 400)
  }
  return `HelloRix error ${status}`
}

export async function hellorix(cfg: Cfg, method: string, path: string, payload?: unknown) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${hellorixKey(cfg)}`, accept: 'application/json', ...(payload ? { 'content-type': 'application/json' } : {}) },
    body: payload ? JSON.stringify(payload) : undefined,
  })
  const text = await res.text()
  let d: unknown = null
  try {
    d = text ? JSON.parse(text) : null
  } catch {
    d = { message: text.slice(0, 300) }
  }
  if (res.status === 401) throw new Error('HelloRix refused the API key (HelloRix → Settings → API keys).')
  if (res.status === 403) throw new Error('This HelloRix key or plan can’t use WhatsApp broadcasts (the key needs broadcasts.send and broadcasts.view).')
  if (!res.ok) throw new Error(why(d, res.status))
  return (d ?? {}) as T
}

const nums = (s: string) => [...new Set([...s.matchAll(/\{\{\s*(\d+)\s*\}\}/g)].map((m) => m[1]))].sort((a, b) => Number(a) - Number(b))

/** a HelloRix template in WATI's shape (what the app lists, picks and previews) */
function toWati(t: T) {
  const body = String(t.preview ?? t.body ?? '')
  const count = typeof t.variables === 'number' ? t.variables : Array.isArray(t.variables) ? t.variables.length : nums(body).length
  const vars = nums(body).length ? nums(body) : Array.from({ length: count }, (_, i) => String(i + 1))
  const h = typeof t.header === 'string' ? t.header : String((t.header as T | null)?.type ?? (t.header as T | null)?.format ?? '')
  const lang = String(t.language ?? '')
  return {
    id: String(t.id ?? t.name),
    wabaId: null,
    elementName: String(t.name ?? ''),
    category: String(t.category ?? ''),
    status: String(t.status ?? '').toUpperCase(),
    language: lang ? { key: lang, value: lang, text: lang } : null,
    lastModified: String(t.updated_at ?? t.created_at ?? ''),
    header: h && h.toUpperCase() !== 'NONE' ? { typeString: h.toLowerCase(), headerTypeString: h.toLowerCase(), text: typeof (t.header as T | null)?.text === 'string' ? String((t.header as T).text) : null } : null,
    body,
    bodyOriginal: body,
    footer: null,
    buttons: [],
    customParams: vars.map((n) => ({ paramName: n, paramValue: '' })),
    rejectionReason: (t.rejection_reason as string) ?? null,
  }
}

/** every template (approved, pending and rejected) */
export async function hellorixList(cfg: Cfg) {
  const d = await hellorix(cfg, 'GET', '/whatsapp/templates?status=ALL')
  return ((d.templates as T[]) ?? []).map(toWati)
}

/** one template's text, to log what went out (the list kept 10 minutes in this instance: a campaign reads it once) */
const listCache = new Map<string, { at: number; list: ReturnType<typeof toWati>[] }>()
async function templateText(cfg: Cfg, name: string, language?: string) {
  try {
    const k = hellorixKey(cfg)
    let hit = listCache.get(k)
    if (!hit || Date.now() - hit.at > 600_000) {
      hit = { at: Date.now(), list: await hellorixList(cfg) }
      listCache.set(k, hit)
    }
    const all = hit.list
    const t = all.find((x) => x.elementName === name && (!language || x.language?.value === language)) ?? all.find((x) => x.elementName === name)
    return t?.body ?? ''
  } catch {
    return ''
  }
}

/**
 * Send an approved template to one number. params: { '1': 'Rahul', '2': 'Monday' } (HelloRix's {{1}}, {{2}}…);
 * params.header_url = the header's image / video / document (else the template's own sample);
 * params.button_1, button_2… = the values of its URL buttons (button_params).
 * webhookUrl: where HelloRix reports sent / delivered / read / failed and replies (the account's BizDock webhook).
 * Returns HelloRix's send id (its webhooks carry it as send_id) and the text that went out.
 */
export async function hellorixSend(cfg: Cfg, to: string, template: string, params: Record<string, string>, opts: { language?: string; webhookUrl?: string; reference?: string } = {}) {
  let phone = String(to ?? '').replace(/\D/g, '')
  if (phone.length === 10) phone = `91${phone}`
  const v = (k: string) => String(params[k] ?? '').trim() || '-'
  const positions = Object.keys(params).filter((k) => /^\d+$/.test(k))
  const variables = Object.fromEntries(positions.map((k) => [k, v(k)]))
  // the template's URL button values, in order (params.button_1, button_2…: e.g. the end of a button link)
  const buttons = Object.keys(params)
    .filter((k) => /^button_\d+$/.test(k))
    .sort((a, b) => Number(a.slice(7)) - Number(b.slice(7)))
    .map((k) => String(params[k] ?? '').trim())
    .filter((x) => x && x !== '-')
  // a number typed in the account's settings picks the sender; one read from HelloRix is only shown (HelloRix picks)
  const from = cfg.number_from === 'provider' ? '' : String(cfg.business_number ?? '').trim()
  const d = await hellorix(cfg, 'POST', '/whatsapp/messages', {
    template,
    ...(opts.language ? { language: opts.language } : {}),
    to: [{ phone: `+${phone}`, ...(opts.reference ? { reference: opts.reference } : {}) }],
    variables,
    ...(params.header_url ? { media_url: params.header_url } : {}),
    ...(buttons.length ? { button_params: buttons } : {}),
    ...(from ? { from } : {}),
    default_region: 'IN',
    respect_quiet_hours: false,
    ...(opts.webhookUrl ? { webhook_url: opts.webhookUrl } : {}),
  })
  const r = ((d.recipients as T[]) ?? [])[0]
  if (!d.id || (r && r.reason)) throw new Error(ERR[String(r?.reason ?? '')] ?? (r?.reason ? `HelloRix didn’t send it: ${String(r.reason)}` : 'HelloRix didn’t send it.'))
  const body = await templateText(cfg, template, opts.language)
  const text = body.replace(/\{\{\s*(\d+)\s*\}\}/g, (_m, n: string) => v(n))
  return { id: String(d.id), text }
}
