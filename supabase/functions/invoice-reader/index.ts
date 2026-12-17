// invoice-reader: reads an expense's uploaded invoice (PDF / image, bucket expense-invoices) with AI and SUGGESTS the
// invoice fields (number, date, vendor, GSTIN, taxable, IGST / CGST / SGST / cess, total). Nothing is saved into the
// expense's own fields: the suggestion goes to expenses.ai_data (ai_status 'read'), and a person checks it in the
// Expense Tracker side panel ("Fill the form") before saving.
//
// AI: the workspace's Gemini (System Connections → Gemini AI) first, then Claude (System Connections → Claude API) if
// Gemini is not connected / busy / fails. Counted in ai_usage (feature invoice_reader).
//
//   POST { action: 'read', expense_id } (from the app, logged in; the caller must be able to see the expense)
//     → { ok: true, read: AiRead } or { error }
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2.49.4'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

const PROMPT = `This is a purchase invoice / bill of an Indian business (it may be a GST tax invoice, a plain bill or a receipt).
Read it and return ONLY a JSON object with these keys (use null when a value is not printed on the invoice, never guess):
"invoice_no" (the invoice / bill number exactly as printed),
"invoice_date" (YYYY-MM-DD),
"vendor" (the seller / supplier name),
"supplier_gstin" (the SELLER's 15-character GSTIN, not the buyer's),
"taxable_value" (number, total before GST),
"igst", "cgst", "sgst", "cess" (numbers, totals of each tax),
"gst_amount" (number, total GST),
"total" (number, the invoice grand total),
"is_gst" (true if it is a GST tax invoice with GST charged, else false),
"category" (one word or two for what was bought, e.g. Software, Rent, Travel, Internet),
"description" (one short line: what was bought),
"confidence" ("high", "medium" or "low": how clearly you could read it),
"unsure" (array of the key names you are not sure about).
Numbers are plain numbers in rupees (no commas, no ₹).`

const SCHEMA = {
  type: 'object',
  properties: {
    invoice_no: { type: 'string', nullable: true },
    invoice_date: { type: 'string', nullable: true },
    vendor: { type: 'string', nullable: true },
    supplier_gstin: { type: 'string', nullable: true },
    taxable_value: { type: 'number', nullable: true },
    igst: { type: 'number', nullable: true },
    cgst: { type: 'number', nullable: true },
    sgst: { type: 'number', nullable: true },
    cess: { type: 'number', nullable: true },
    gst_amount: { type: 'number', nullable: true },
    total: { type: 'number', nullable: true },
    is_gst: { type: 'boolean', nullable: true },
    category: { type: 'string', nullable: true },
    description: { type: 'string', nullable: true },
    confidence: { type: 'string', enum: ['high', 'medium', 'low'], nullable: true },
    unsure: { type: 'array', items: { type: 'string' }, nullable: true },
  },
}

type Conn = { id: string; provider: 'gemini' | 'claude'; key: string; model: string }
type Read = Record<string, unknown>

const mimeOf = (p: string) =>
  ({ pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', heic: 'image/heic' })[p.split('.').pop()?.toLowerCase() ?? ''] ?? 'application/pdf'

function b64(bytes: Uint8Array) {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}
const parseJson = (s: string): Read => {
  const a = s.indexOf('{')
  const b = s.lastIndexOf('}')
  const v = JSON.parse(a >= 0 && b > a ? s.slice(a, b + 1) : s)
  if (!v || typeof v !== 'object') throw new Error('not an object')
  return v as Read
}
const num = (v: unknown) => {
  if (v === null || v === undefined || v === '') return null
  const n = Number(String(v).replace(/[₹,\s]/g, ''))
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null
}
const str = (v: unknown) => (v === null || v === undefined || String(v).trim() === '' ? null : String(v).trim())
function clean(r: Read): Read {
  const date = str(r.invoice_date)
  const gstin = str(r.supplier_gstin)?.toUpperCase().replace(/\s/g, '') ?? null
  const conf = str(r.confidence)
  return {
    invoice_no: str(r.invoice_no),
    invoice_date: date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null,
    vendor: str(r.vendor),
    supplier_gstin: gstin && gstin.length === 15 ? gstin : null,
    taxable_value: num(r.taxable_value),
    igst: num(r.igst),
    cgst: num(r.cgst),
    sgst: num(r.sgst),
    cess: num(r.cess),
    gst_amount: num(r.gst_amount),
    total: num(r.total),
    is_gst: typeof r.is_gst === 'boolean' ? r.is_gst : null,
    category: str(r.category),
    description: str(r.description),
    confidence: conf === 'high' || conf === 'medium' || conf === 'low' ? conf : null,
    unsure: Array.isArray(r.unsure) ? r.unsure.map(String) : [],
  }
}

async function connections(admin: SupabaseClient, tenantId: string): Promise<Conn[]> {
  const { data } = await admin.from('integrations').select('id, provider, config, updated_at').eq('tenant_id', tenantId).in('provider', ['gemini', 'claude']).eq('is_enabled', true).order('updated_at', { ascending: false })
  const out: Conn[] = []
  for (const p of ['gemini', 'claude'] as const) {
    const row = ((data ?? []) as { id: string; provider: string; config: Record<string, string> }[]).find((c) => c.provider === p)
    const key = String(row?.config?.api_key ?? '').trim()
    if (row && key) out.push({ id: String(row.id), provider: p, key, model: String(row.config.model || (p === 'gemini' ? 'gemini-flash-latest' : 'claude-haiku-4-5')) })
  }
  return out
}

async function askGemini(c: Conn, mime: string, data: string) {
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(c.model)}:generateContent`, {
    method: 'POST',
    headers: { 'x-goog-api-key': c.key, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(55_000),
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ inline_data: { mime_type: mime, data } }, { text: PROMPT }] }],
      generationConfig: { temperature: 0, maxOutputTokens: 2048, responseMimeType: 'application/json', responseSchema: SCHEMA },
    }),
  })
  const d = await r.json().catch(() => null)
  if (!r.ok) throw new Error(`Gemini: ${d?.error?.message ?? r.status}`)
  const text = (d?.candidates?.[0]?.content?.parts ?? []).map((p: { text?: string }) => p.text ?? '').join('')
  const u = d?.usageMetadata ?? {}
  return { read: parseJson(text), inTok: Number(u.promptTokenCount ?? 0), outTok: Number(u.candidatesTokenCount ?? 0) + Number(u.thoughtsTokenCount ?? 0) }
}

async function askClaude(c: Conn, mime: string, data: string) {
  const part = mime === 'application/pdf'
    ? { type: 'document', source: { type: 'base64', media_type: mime, data } }
    : { type: 'image', source: { type: 'base64', media_type: mime, data } }
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': c.key, 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(55_000),
    body: JSON.stringify({ model: c.model, max_tokens: 2048, temperature: 0, messages: [{ role: 'user', content: [part, { type: 'text', text: PROMPT }] }] }),
  })
  const d = await r.json().catch(() => null)
  if (!r.ok) throw new Error(`Claude: ${d?.error?.message ?? r.status}`)
  const text = (d?.content ?? []).map((p: { text?: string }) => p.text ?? '').join('')
  return { read: parseJson(text), inTok: Number(d?.usage?.input_tokens ?? 0), outTok: Number(d?.usage?.output_tokens ?? 0) }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  const b = await req.json().catch(() => ({}))
  if (b.action !== 'read') return json({ error: 'Unknown action' }, 400)

  const auth = req.headers.get('Authorization') ?? ''
  const asCaller = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } })
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })
  const { data: me } = await asCaller.auth.getUser()
  if (!me.user) return json({ error: 'Please log in again.' }, 401)

  // the caller must be able to see the expense (row-level security decides)
  const { data: exp } = await asCaller.from('expenses').select('id, tenant_id, invoice_path, invoice_bucket').eq('id', String(b.expense_id ?? '')).maybeSingle()
  if (!exp) return json({ error: 'Expense not found.' }, 404)
  if (!exp.invoice_path) return json({ error: 'Upload the invoice first.' })

  const fail = async (msg: string) => {
    await admin.from('expenses').update({ ai_status: 'failed', ai_error: msg }).eq('id', exp.id)
    return json({ error: msg })
  }

  const { data: file, error: dlErr } = await admin.storage.from(exp.invoice_bucket || 'expense-invoices').download(exp.invoice_path)
  if (dlErr || !file) return fail('Could not open the invoice file.')
  const bytes = new Uint8Array(await file.arrayBuffer())
  if (bytes.length > 18 * 1024 * 1024) return fail('The invoice file is too big for the AI reader (max 18 MB).')
  const mime = mimeOf(exp.invoice_path)
  const data = b64(bytes)

  const conns = await connections(admin, exp.tenant_id)
  if (!conns.length) return fail('No AI is connected. Connect Gemini AI or Claude API in System Connections.')

  const errors: string[] = []
  for (const c of conns) {
    try {
      const out = c.provider === 'gemini' ? await askGemini(c, mime, data) : await askClaude(c, mime, data)
      const read = clean(out.read)
      await admin.from('ai_usage').insert({ tenant_id: exp.tenant_id, integration_id: c.id, model: c.model, feature: 'invoice_reader', input_tokens: out.inTok, output_tokens: out.outTok, member_id: null })
      await admin.from('expenses').update({ ai_status: 'read', ai_data: read, ai_error: null }).eq('id', exp.id)
      return json({ ok: true, read })
    } catch (e) {
      errors.push((e as Error).name === 'TimeoutError' ? `${c.provider}: timeout` : (e as Error).message)
    }
  }
  return fail(`The AI could not read this invoice (${errors.join('; ')}).`)
})
