// Interakt (WhatsApp provider): templates and sending, shaped like WATI's so the app treats both the same.
// Auth: the Secret Key from Interakt → Settings → Developer Setting, sent as "Authorization: Basic <key>" (already encoded).
const API = 'https://api.interakt.ai'

export type Cfg = Record<string, string>
type T = Record<string, unknown>

export function interaktKey(cfg: Cfg) {
  const key = String(cfg.api_key ?? '').trim().replace(/^Basic\s+/i, '')
  if (!key) throw new Error('The Interakt secret key is missing (System Connections → WhatsApp).')
  return key
}

/** Interakt's own words for a refusal */
function why(d: unknown, status: number) {
  if (d && typeof d === 'object') {
    const o = d as T
    const m = o.message ?? o.error ?? o.detail ?? o.errors
    // the details beside a short message (e.g. "Invalid input" + which field)
    const extra = Object.fromEntries(Object.entries(o).filter(([k, v]) => !['message', 'result'].includes(k) && v != null && v !== ''))
    const more = typeof m === 'string' && Object.keys(extra).length ? ` (${JSON.stringify(extra).slice(0, 300)})` : ''
    if (m) return typeof m === 'string' ? m + more : JSON.stringify(m).slice(0, 400)
  }
  return `Interakt error ${status}`
}

export async function interakt(cfg: Cfg, method: string, path: string, payload?: unknown, form?: FormData) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { Authorization: `Basic ${interaktKey(cfg)}`, accept: 'application/json', ...(payload ? { 'content-type': 'application/json' } : {}) },
    body: form ?? (payload ? JSON.stringify(payload) : undefined),
  })
  const text = await res.text()
  let d: unknown = null
  try {
    d = text ? JSON.parse(text) : null
  } catch {
    d = { message: text.slice(0, 300) }
  }
  if (res.status === 401 || res.status === 403) throw new Error('Interakt refused the secret key (Interakt → Settings → Developer Setting; API needs the Growth plan or higher).')
  if (!res.ok || (d as T)?.result === false) throw new Error(why(d, res.status))
  return (d ?? {}) as T
}

const parseButtons = (b: unknown): T[] => {
  if (Array.isArray(b)) return b as T[]
  if (typeof b === 'string' && b.trim().startsWith('[')) {
    try {
      return JSON.parse(b) as T[]
    } catch {
      return []
    }
  }
  return []
}
const nums = (s: string) => [...new Set([...s.matchAll(/\{\{\s*(\d+)\s*\}\}/g)].map((m) => m[1]))].sort((a, b) => Number(a) - Number(b))

/** an Interakt template in WATI's shape (what the app lists, picks and previews) */
function toWati(t: T) {
  const body = String(t.body ?? '')
  const fmt = String(t.header_format ?? '').toUpperCase()
  return {
    id: String(t.id ?? t.name),
    wabaId: null,
    elementName: String(t.name ?? ''),
    displayName: String(t.display_name ?? t.name ?? ''),
    category: String(t.category ?? ''),
    status: String(t.approval_status ?? '').toUpperCase(),
    language: t.language ? { key: String(t.language), value: String(t.language), text: String(t.language) } : null,
    lastModified: String(t.modified_at_utc ?? t.created_at_utc ?? ''),
    header: fmt ? { typeString: fmt.toLowerCase(), headerTypeString: fmt.toLowerCase(), text: (t.header as string) ?? null, link: (t.header_handle_file_url as string) ?? undefined } : null,
    body,
    bodyOriginal: body,
    footer: (t.footer as string) ?? null,
    buttons: parseButtons(t.buttons).map((b) => {
      const type = String(b.type ?? '').toUpperCase()
      return {
        type: type === 'URL' ? 'url' : type === 'PHONE_NUMBER' ? 'call' : type === 'COPY_CODE' ? 'copy_offer_code' : 'quick_reply',
        parameter: { text: String(b.text ?? ''), url: (b.url as string) ?? undefined, phoneNumber: (b.phone_number as string) ?? undefined },
      }
    }),
    customParams: nums(body).map((n) => ({ paramName: n, paramValue: '' })),
    rejectionReason: (t.rejection_reason as string) ?? null,
  }
}

/** every template: approved, pending and rejected (Interakt lists one status at a time, 100 a page) */
export async function interaktList(cfg: Cfg) {
  const seen = new Map<string, ReturnType<typeof toWati>>()
  for (const status of ['APPROVED', 'PENDING', 'REJECTED']) {
    for (let offset = 0; offset < 2000; offset += 100) {
      let d: T
      try {
        d = await interakt(cfg, 'GET', `/v1/public/track/organization/templates?offset=${offset}&autosubmitted_for=all&language=all&approval_status=${status}`)
      } catch (e) {
        if (status === 'APPROVED') throw e
        break
      }
      const items = (((d.results as T)?.templates as T[]) ?? []) as T[]
      for (const t of items) seen.set(String(t.id ?? t.name), toWati(t))
      if (!d.has_next || !items.length) break
    }
  }
  return [...seen.values()]
}

/** one template by its code name (to know its language, header and variables when sending) */
/** a template by name (kept 10 minutes in this instance, so a campaign doesn't look it up for every number) */
const findCache = new Map<string, { at: number; t: T | null }>()
export async function interaktFind(cfg: Cfg, name: string) {
  const key = `${interaktKey(cfg)}|${name}`
  const hit = findCache.get(key)
  if (hit && hit.t && Date.now() - hit.at < 600_000) return hit.t
  const t = await interaktFindNow(cfg, name)
  findCache.set(key, { at: Date.now(), t })
  return t
}
async function interaktFindNow(cfg: Cfg, name: string) {
  const d = await interakt(cfg, 'GET', `/v1/public/track/organization/templates?offset=0&autosubmitted_for=all&language=all&template_name=${encodeURIComponent(name)}`)
  const items = (((d.results as T)?.templates as T[]) ?? []) as T[]
  return items.find((t) => t.name === name) ?? items[0] ?? null
}

/** "+91 98765 43210" / "919876543210" / "9876543210" → { countryCode: '+91', phoneNumber: '9876543210' } */
const TWO_DIGIT = new Set(['20', '27', '30', '31', '32', '33', '34', '36', '39', '40', '41', '43', '44', '45', '46', '47', '48', '49', '51', '52', '53', '54', '55', '56', '57', '58', '60', '61', '62', '63', '64', '65', '66', '81', '82', '84', '86', '90', '91', '92', '93', '94', '95', '98'])
/** a number → Interakt's country code + number: 10 digits are Indian; otherwise the country code is read from the front (e.g. 61 3 5034 5555 → +61) */
export function splitPhone(raw: string) {
  let d = String(raw ?? '').replace(/\D/g, '')
  if (d.startsWith('00')) d = d.slice(2)
  if (d.length === 11 && d.startsWith('0')) d = d.slice(1)
  if (d.length === 10) return { countryCode: '+91', phoneNumber: d }
  if (d.length === 12 && d.startsWith('91')) return { countryCode: '+91', phoneNumber: d.slice(2) }
  if (d.length > 10) {
    // the country code's own length (ITU): 1 and 7 are one digit, these are two, every other code is three
    const cc = /^[17]/.test(d) ? d.slice(0, 1) : TWO_DIGIT.has(d.slice(0, 2)) ? d.slice(0, 2) : d.slice(0, 3)
    return { countryCode: `+${cc}`, phoneNumber: d.slice(cc.length) }
  }
  throw new Error('Not a valid WhatsApp number.')
}

/**
 * Send an approved template. params: { '1': 'Rahul', '2': 'Monday' } (Interakt's {{1}}, {{2}}); a header variable can be
 * given as 'h1'. Media headers use the template's own sample file unless params.header_url is given.
 */
export async function interaktSend(cfg: Cfg, to: string, template: string, params: Record<string, string>, callback?: string) {
  const t = await interaktFind(cfg, template)
  if (!t) throw new Error(`Interakt has no template named "${template}".`)
  if (String(t.approval_status ?? '').toUpperCase() !== 'APPROVED') throw new Error(`The template "${template}" isn't approved yet in Interakt.`)
  const v = (k: string) => String(params[k] ?? '').trim() || '-'
  const tpl: T = { name: template, languageCode: String(t.language ?? 'en') }
  const bodyVars = nums(String(t.body ?? ''))
  if (bodyVars.length) tpl.bodyValues = bodyVars.map(v)
  const fmt = String(t.header_format ?? '').toUpperCase()
  if (fmt === 'TEXT' && nums(String(t.header ?? '')).length) tpl.headerValues = [String(params.h1 ?? params['1'] ?? '').trim() || '-']
  if (fmt === 'IMAGE' || fmt === 'VIDEO' || fmt === 'DOCUMENT') {
    const url = String(params.header_url ?? t.header_handle_file_url ?? '')
    if (url) tpl.headerValues = [url]
    if (fmt === 'DOCUMENT') tpl.fileName = String(t.header_handle_file_name ?? 'document.pdf')
  }
  // a link button ending in a variable (…/{{1}}): its value goes by the button's position, e.g. { "0": ["9DAWSE"] }.
  // Given as params.b0, b1 … (the button's position), else params.link.
  const buttonValues: Record<string, string[]> = {}
  parseButtons(t.buttons).forEach((b, i) => {
    if (String(b.type ?? '').toUpperCase() === 'URL' && /\{\{\s*\d+\s*\}\}/.test(String(b.url ?? ''))) {
      const val = String(params[`b${i}`] ?? params.link ?? '').trim()
      if (!val) throw new Error(`The template "${template}" has a link with a variable: give its value (the end of the link).`)
      buttonValues[String(i)] = [val]
    }
  })
  if (Object.keys(buttonValues).length) tpl.buttonValues = buttonValues
  const d = await interakt(cfg, 'POST', '/v1/public/message/', { ...splitPhone(to), type: 'Template', callbackData: callback ?? 'bizdock', template: tpl })
  // the text that went out, with the values filled in
  const text = String(t.body ?? '').replace(/\{\{\s*(\d+)\s*\}\}/g, (_m, n: string) => v(n))
  return { id: d.id ? String(d.id) : null, text }
}

/** a free text reply (only inside WhatsApp's 24-hour window after the person last wrote) */
export async function interaktText(cfg: Cfg, to: string, message: string) {
  const d = await interakt(cfg, 'POST', '/v1/public/message/', { ...splitPhone(to), type: 'Text', callbackData: 'bizdock', data: { message } })
  return { id: d.id ? String(d.id) : null }
}

const LANG: Record<string, string> = { en: 'English', en_US: 'English (US)', en_GB: 'English (UK)', hi: 'Hindi', gu: 'Gujarati', mr: 'Marathi', ta: 'Tamil', te: 'Telugu', kn: 'Kannada', bn: 'Bengali', pa: 'Punjabi', ml: 'Malayalam' }
const CAT: Record<string, string> = { MARKETING: 'Marketing', UTILITY: 'Utility', AUTHENTICATION: 'Authentication' }

/** the app's template form (WATI's shape) → Interakt's create template; named {{name}} variables become {{1}}, {{2}}… */
/** a button's phone number as Meta wants it: with the country code (+91 added to a 10-digit Indian number) */
const phoneE164 = (v: unknown) => {
  const raw = String(v ?? '').trim()
  const d = raw.replace(/\D/g, '')
  if (!d) return raw
  if (d.length === 10) return `+91${d}`
  if (d.length === 11 && d.startsWith('0')) return `+91${d.slice(1)}`
  return `+${d}`
}

export async function interaktCreate(cfg: Cfg, w: T) {
  const samples = Object.fromEntries(((w.customParams as { paramName: string; paramValue: string }[]) ?? []).map((p) => [p.paramName, p.paramValue]))
  const order: string[] = []
  const numbered = (s: string) =>
    s.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_m, k: string) => {
      if (!order.includes(k)) order.push(k)
      return `{{${order.indexOf(k) + 1}}}`
    })
  const body = numbered(String(w.body ?? ''))
  const bodyText = order.map((k) => String(samples[k] ?? '').trim() || k)
  const out: T = {
    display_name: String(w.elementName ?? '').trim(),
    language: LANG[String(w.language ?? 'en')] ?? String(w.language ?? 'English'),
    category: CAT[String(w.category ?? '').toUpperCase()] ?? 'Marketing',
    body,
    body_text: bodyText,
    footer: String(w.footer ?? '').trim() || null,
    header_format: null,
  }
  const h = (w.header ?? {}) as T
  const ht = String(h.type ?? '').toLowerCase()
  if (ht === 'text' && String(h.text ?? '').trim()) {
    const hOrder: string[] = []
    out.header_format = 'TEXT'
    out.header = String(h.text).replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_m, k: string) => {
      if (!hOrder.includes(k)) hOrder.push(k)
      return `{{${hOrder.indexOf(k) + 1}}}`
    })
    out.header_text = hOrder.map((k) => String(samples[k] ?? '').trim() || k)
  } else if (['image', 'video', 'document'].includes(ht) && String(h.link ?? '')) {
    // Interakt needs Meta's media handle: upload the sample file through Interakt
    const file = await fetch(String(h.link))
    if (!file.ok) throw new Error('Could not read the header file to upload it.')
    const blob = await file.blob()
    const fd = new FormData()
    fd.append('uploadFile', blob, String(h.link).split('/').pop() || `header.${ht === 'document' ? 'pdf' : ht === 'video' ? 'mp4' : 'jpg'}`)
    const up = await interakt(cfg, 'POST', '/v1/public/track/files/upload_to_fb/?fileCategory=message_template_media', undefined, fd)
    const data = (up.data ?? {}) as T
    out.header_format = ht.toUpperCase()
    out.header_handle = [data.file_handle]
    out.header_handle_file_url = data.file_url
    out.header_handle_file_name = data.file_name
  }
  const btns = ((w.buttons as { type: string; parameter: Record<string, string> }[]) ?? []).filter((b) => b.parameter?.text)
  if (btns.length) {
    const quick = btns.every((b) => b.type === 'quick_reply')
    out.button_type = quick ? 'Quick Replies' : 'Call To Action'
    const buttonSamples: string[] = []
    out.buttons = btns.map((b) => {
      if (b.type === 'url') {
        // a link with a variable at its end (…/{{code}}): Meta wants it as {{1}} (the button's own numbering)
        // and one full example link to review, e.g. https://site.com/join/{{1}} + ["https://site.com/join/9DAWSE"]
        const raw = String(b.parameter.url ?? '').trim()
        const m = raw.match(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}\s*$/)
        if (!m) return { type: 'URL', text: b.parameter.text, url: raw }
        const base = raw.slice(0, m.index)
        const sample = String(samples[m[1]] ?? '').trim() || 'example'
        // Interakt also wants the link's sample value in button_text (like body_text for the body), else it answers
        // "Please enter correct number of sample variables"
        buttonSamples.push(`${base}${sample}`, sample)
        return { type: 'URL', text: b.parameter.text, url: `${base}{{1}}`, example: [`${base}${sample}`] }
      }
      if (b.type === 'call') return { type: 'PHONE_NUMBER', text: b.parameter.text, phone_number: phoneE164(b.parameter.phoneNumber) }
      return { type: 'QUICK_REPLY', text: b.parameter.text }
    })
    if (buttonSamples.length) {
      // Interakt has no public doc for this field's shape: try the likely shapes in turn (the full sample link, then the
      // value alone), and keep the first one Interakt takes. A refused try creates nothing.
      const [full, value] = buttonSamples
      // Interakt: button_text is one string ("str type expected" for a list)
      const shapes: unknown[] = [full, value]
      const errors: string[] = []
      for (const shape of shapes) {
        try {
          const d = await interakt(cfg, 'POST', '/v1/public/track/templates/', { ...out, button_text: shape })
          return (d.data ?? d) as T
        } catch (e) {
          const msg = (e as Error).message
          console.log('interakt create button_text', JSON.stringify(shape), msg)
          errors.push(msg)
          if (!/invalid input|sample variable/i.test(msg)) throw e
        }
      }
      throw new Error(errors[errors.length - 1])
    }
  }
  const d = await interakt(cfg, 'POST', '/v1/public/track/templates/', out)
  return (d.data ?? d) as T
}
