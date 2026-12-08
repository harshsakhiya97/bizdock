// lead-research: a public business profile of a lead (Lead page → Research), the way Komal does it —
//   A. the lead's website, opened here (20 s): title, description, social links, emails / phones on it, page text
//   B. the AI in System Connections → AI order → Lead research (default: Gemini with Google Search first, Claude with
//      web search when Gemini is busy / fails; the monthly ₹ limit; counted in ai_usage as lead_research): who they are,
//      the business, profiles with URLs, ads, reviews, news, what they share in public. No search allowed on a key →
//      asked again without search (search_used = false). Only the lead's public data — no offers, no fit score.
//   C. quick links built here (Google, LinkedIn, Meta Ad Library, Google Ads Transparency, …)
// Only public, professional / business information — never home address, family, health, religion, caste, politics,
// personal finance or legal matters. Nothing guessed; a profile without a URL is dropped.
//
//   POST { action: 'start', lead_id }   (from the app, logged in) → { id, status }: answers at once, the
//        research runs in the background (30–170 s); the app reads lead_research until it is done / failed.
//        A run already going for the lead (under 4 minutes old) is returned instead of a new one.
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2.49.4'

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void }

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

const FREE_MAIL = new Set(['gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.co.in', 'ymail.com', 'rediffmail.com', 'hotmail.com', 'outlook.com', 'live.com', 'msn.com', 'icloud.com', 'me.com', 'aol.com', 'proton.me', 'protonmail.com', 'zoho.com', 'zohomail.in'])

const SYSTEM = `You are Komal, a careful researcher for an Indian company. You find the public information about a lead (a person or business that contacted us) using web search and the facts given.
Rules:
- Only public, professional and business information: their work, role, company, products, prices, online profiles, ads, reviews, news, talks, podcasts, awards, and what they publicly post about.
- Never include home address, family members, health, religion, caste, politics, financial or legal personal details, or anything private, even if you find it.
- Never invent anything. If you could not find something, leave it empty and add it to "not_found". Give a URL for every profile you list.
- Names can be common: only use results that match at least two of the given clues (name, phone, email, email domain, website, city, company). Say how sure you are.
- Simple English an Indian business owner understands. No emojis. Answer only JSON.`

const SHAPE = `Return JSON:
{"match_confidence":"high|medium|low","match_note":"which clues matched",
"summary":"4-5 lines: who they are, what they do, where they are online",
"basic":{"name":"","city":"","languages":"","public_emails":[""],"public_phones":[""],"website":""},
"person":{"name":"","role":"","company":"","city":"","about":"","experience":"","education":"","skills":[""],"achievements":[""]},
"business":{"name":"","what_they_do":"","products":[""],"customers":"","city":"","founded":"","team_size":"","price_range":"","website":"","listings":[{"platform":"Google Maps|Justdial|IndiaMART|Other","url":"","rating":"","note":""}]},
"personal":{"public_bio":"","content_topics":[""],"public_interests":[""],"audience":"","media_mentions":[""]},
"profiles":[{"platform":"LinkedIn|Instagram|Facebook|YouTube|X|Google Maps|Justdial|IndiaMART|Other","url":"","handle":"","followers":"","note":"what they post / how active","confidence":"high|medium|low"}],
"ads":{"running":"yes|no|unknown","where":"","details":""},
"reviews":{"google_rating":"","review_count":"","notes":""},
"news":[{"title":"","url":"","date":"","note":""}],
"not_found":[""]}
"personal" is only what they say about themselves in public (their public bio, what their content is about, interests they post about, their audience, interviews) — never home, family, health, religion, caste, politics or money.`

// ---------- the AI order (System Connections → AI order → Lead research) and the monthly ₹ limit ----------
type Provider = 'gemini' | 'claude'
type Level = { provider: Provider; id: string; key: string; model: string; name: string }
type Route = { enabled: boolean; levels: Level[]; failOn: Set<string>; limitHit: string | null }
class AiFail extends Error {
  constructor(public kind: 'busy' | 'error' | 'bad_answer' | 'not_connected', msg: string) {
    super(msg)
  }
}
const ALL_FAIL = ['busy', 'error', 'bad_answer', 'not_connected']
const USD = 88
async function aiRoute(admin: SupabaseClient, tenantId: string): Promise<Route> {
  const [{ data: route }, { data: conns }] = await Promise.all([
    admin.from('ai_routes').select('enabled, levels, fail_on').eq('tenant_id', tenantId).eq('feature', 'lead_research').maybeSingle(),
    admin.from('integrations').select('id, provider, config, updated_at').eq('tenant_id', tenantId).in('provider', ['gemini', 'claude']).eq('is_enabled', true).order('updated_at', { ascending: false }),
  ])
  const conn = (p: string) => ((conns ?? []) as { id: string; provider: string; config: Record<string, string> }[]).find((c) => c.provider === p)
  const g = conn('gemini')
  const c = conn('claude')
  const want = ((route?.levels as { provider: string; model?: string }[] | undefined) ?? [{ provider: 'gemini' }, { provider: 'claude' }]).filter((l) => l.provider === 'gemini' || l.provider === 'claude')
  const levels: Level[] = want.map((l) => {
    const row = l.provider === 'gemini' ? g : c
    const cfg = (row?.config ?? {}) as Record<string, string>
    // research needs a model that can search: Gemini Flash (not Flash-Lite) unless the AI order names one
    const def = l.provider === 'gemini' ? 'gemini-flash-latest' : cfg.model || 'claude-haiku-4-5'
    return { provider: l.provider as Provider, id: row ? String(row.id) : '', key: String(cfg.api_key ?? '').trim(), model: String(l.model || def), name: l.provider === 'gemini' ? 'Gemini' : 'Claude' }
  })
  let limitHit: string | null = null
  const gc = (g?.config ?? {}) as Record<string, string>
  const limit = Number(gc.monthly_limit || 0)
  if (limit > 0) {
    const ist = new Date(Date.now() + 330 * 60_000)
    const start = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), 1) - 330 * 60_000).toISOString()
    const { data } = await admin.from('ai_usage').select('model, input_tokens, output_tokens').eq('tenant_id', tenantId).gte('created_at', start).limit(200000)
    const cc = (c?.config ?? {}) as Record<string, string>
    const spent =
      ((data ?? []) as { model: string; input_tokens: number; output_tokens: number }[]).reduce((t, r) => {
        if (/^claude/i.test(r.model ?? '')) {
          const fam = /opus/i.test(r.model) ? [15, 75] : /sonnet/i.test(r.model) ? [3, 15] : [1, 5]
          return t + Number(r.input_tokens) * Number(cc.price_in || fam[0] * USD) + Number(r.output_tokens) * Number(cc.price_out || fam[1] * USD)
        }
        return t + Number(r.input_tokens) * Number(gc.price_in || 0) + Number(r.output_tokens) * Number(gc.price_out || 0)
      }, 0) / 1e6
    if (spent >= limit) limitHit = `This month’s AI limit (₹${limit.toLocaleString('en-IN')}) is used up. Raise it in System Connections → Gemini AI, or wait till next month.`
  }
  return { enabled: route ? !!route.enabled : true, levels, failOn: new Set((route?.fail_on as string[] | undefined) ?? ALL_FAIL), limitHit }
}
/** why research can't start now (no AI connected, turned off, limit used up), or null */
function cannotStart(r: Route) {
  if (!r.enabled) return 'Lead research is turned off in System Connections → AI order.'
  if (r.limitHit) return r.limitHit
  if (!r.levels.some((l) => l.key)) return 'No AI is connected for lead research. Ask the admin to add the Gemini (or Claude) key in System Connections.'
  return null
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
type AiOut = { text: string; sources: { title: string; url: string }[]; provider: Provider; model: string; integrationId: string; inTok: number; outTok: number; searchUsed: boolean }

/** Gemini, with Google Search (without it when the key isn't allowed to search) */
async function gemini(l: Level, prompt: string): Promise<AiOut> {
  let search = true
  for (let attempt = 0; attempt < 4; attempt++) {
    let r: Response
    try {
      r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(l.model)}:generateContent`, {
        method: 'POST',
        headers: { 'x-goog-api-key': l.key, 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(120_000),
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: SYSTEM }] },
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          ...(search ? { tools: [{ google_search: {} }] } : {}),
          // Google Search can't be used with a JSON response type: the JSON is asked for in the prompt
          generationConfig: { temperature: 0.2, maxOutputTokens: 8192, ...(search ? {} : { responseMimeType: 'application/json' }) },
        }),
      })
    } catch (e) {
      throw new AiFail('error', `Gemini didn’t answer (${(e as Error).name === 'TimeoutError' ? 'timeout' : (e as Error).message})`)
    }
    const d = await r.json().catch(() => ({}))
    const msg = String(d?.error?.message ?? '')
    const busy = r.status === 503 || /overloaded|high demand|try again later/i.test(msg) || (r.status === 429 && !/search|grounding|tool/i.test(msg))
    if (busy && attempt === 0) {
      await sleep(2500)
      continue
    }
    if (busy) throw new AiFail('busy', msg ? `Gemini: ${msg}` : 'Gemini is busy.')
    // the key may not search (quota / not allowed): once more without Google Search
    if (!r.ok && search && (r.status === 400 || r.status === 403 || r.status === 429)) {
      search = false
      continue
    }
    if (!r.ok) throw new AiFail('error', msg ? `Gemini: ${msg}` : `Gemini error ${r.status}`)
    const cand = d?.candidates?.[0] ?? {}
    const text = ((cand?.content?.parts ?? []) as { text?: string; thought?: boolean }[]).filter((p) => !p.thought).map((p) => p.text ?? '').join('').trim()
    if (!text) throw new AiFail('bad_answer', `Gemini gave no answer (${cand?.finishReason ?? 'empty'}).`)
    const chunks = (cand?.groundingMetadata?.groundingChunks ?? []) as { web?: { uri?: string; title?: string } }[]
    const sources = chunks.map((c) => ({ title: String(c.web?.title ?? ''), url: String(c.web?.uri ?? '') })).filter((x) => x.url).slice(0, 30)
    const u = d?.usageMetadata ?? {}
    return { text, sources, provider: 'gemini', model: l.model, integrationId: l.id, inTok: Number(u.promptTokenCount ?? 0) + Number(u.toolUsePromptTokenCount ?? 0), outTok: Number(u.candidatesTokenCount ?? 0) + Number(u.thoughtsTokenCount ?? 0), searchUsed: search }
  }
  throw new AiFail('busy', 'Gemini is busy.')
}

/** Claude, with its web search (without it when the account can't search) */
async function claude(l: Level, prompt: string): Promise<AiOut> {
  let search = true
  for (let attempt = 0; attempt < 2; attempt++) {
    let r: Response
    try {
      r = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'x-api-key': l.key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
        signal: AbortSignal.timeout(150_000),
        body: JSON.stringify({
          model: l.model,
          max_tokens: 8192,
          system: `${SYSTEM}\n\nReply with one JSON object only (no text before or after it, no code fences).`,
          messages: [{ role: 'user', content: prompt }],
          ...(search ? { tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 8 }] } : {}),
        }),
      })
    } catch (e) {
      throw new AiFail('error', `Claude didn’t answer (${(e as Error).name === 'TimeoutError' ? 'timeout' : (e as Error).message})`)
    }
    const d = await r.json().catch(() => ({}))
    const msg = String(d?.error?.message ?? '')
    if (r.status === 429 || r.status === 529) throw new AiFail('busy', msg ? `Claude: ${msg}` : 'Claude is busy.')
    if (!r.ok && search && r.status === 400) {
      search = false
      continue
    }
    if (!r.ok) throw new AiFail('error', msg ? `Claude: ${msg}` : `Claude error ${r.status}`)
    const blocks = (d?.content ?? []) as { type: string; text?: string; content?: { type: string; url?: string; title?: string }[] }[]
    const text = blocks.filter((x) => x.type === 'text').map((x) => x.text ?? '').join('').trim()
    if (!text) throw new AiFail('bad_answer', 'Claude gave no answer.')
    const sources = blocks
      .filter((x) => x.type === 'web_search_tool_result' && Array.isArray(x.content))
      .flatMap((x) => x.content!.filter((c) => c.type === 'web_search_result' && c.url).map((c) => ({ title: String(c.title ?? ''), url: String(c.url) })))
      .slice(0, 30)
    return { text, sources, provider: 'claude', model: l.model, integrationId: l.id, inTok: Number(d?.usage?.input_tokens ?? 0), outTok: Number(d?.usage?.output_tokens ?? 0), searchUsed: search }
  }
  throw new AiFail('error', 'Claude didn’t answer.')
}

/** Level 1, then the next level when it fails in a way the AI order moves on for; the answer must be usable JSON */
async function askAi(admin: SupabaseClient, tenantId: string, route: Route, prompt: string): Promise<{ out: AiOut; parsed: Record<string, unknown> }> {
  let last: AiFail | null = null
  for (let i = 0; i < route.levels.length; i++) {
    const l = route.levels[i]
    try {
      if (!l.key) throw new AiFail('not_connected', `${l.name} is not connected.`)
      const out = l.provider === 'gemini' ? await gemini(l, prompt) : await claude(l, prompt)
      await admin.from('ai_usage').insert({ tenant_id: tenantId, integration_id: out.integrationId || null, model: out.model, feature: 'lead_research', input_tokens: out.inTok, output_tokens: out.outTok, member_id: null })
      const parsed = parseJson(out.text)
      if (!parsed) throw new AiFail('bad_answer', `${l.name} gave no usable answer.`)
      return { out, parsed }
    } catch (e) {
      if (!(e instanceof AiFail)) throw e
      last = e
      if (i === route.levels.length - 1 || !route.failOn.has(e.kind)) break
    }
  }
  throw last ?? new Error('No AI answered.')
}

// ---------- 1. clean the input ----------
function cleanPhone(v: string | null) {
  let d = String(v ?? '').replace(/\D/g, '').replace(/^0+/, '')
  if (d.length === 10 && /^[6-9]/.test(d)) return `+91${d}`
  if (d.length === 12 && d.startsWith('91')) return `+${d}`
  if (d.length >= 8) return `+${d}`
  d = ''
  return d
}
function cleanSite(v: string | null) {
  let s = String(v ?? '').trim()
  if (!s) return ''
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`
  try {
    const u = new URL(s)
    if (!u.hostname.includes('.')) return ''
    return `${u.origin}${u.pathname === '/' ? '' : u.pathname}`
  } catch {
    return ''
  }
}

// ---------- A. open the website ----------
type Site = { ok: true; url: string; title: string; description: string; links: string[]; emails: string[]; phones: string[]; text: string } | { ok: false; url: string; error: string }
const SOCIAL = /(linkedin\.com|instagram\.com|facebook\.com|fb\.com|youtube\.com|youtu\.be|twitter\.com|x\.com|wa\.me|api\.whatsapp\.com|justdial\.com|indiamart\.com|g\.page|maps\.app\.goo\.gl|google\.com\/maps)/i
async function openSite(url: string): Promise<Site> {
  const ctl = new AbortController()
  const t = setTimeout(() => ctl.abort(), 20_000)
  try {
    const r = await fetch(url, { signal: ctl.signal, redirect: 'follow', headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36', Accept: 'text/html,*/*' } })
    if (!r.ok) return { ok: false, url, error: `Website did not open (${r.status})` }
    const html = (await r.text()).slice(0, 1_500_000)
    const pick = (re: RegExp) => (html.match(re)?.[1] ?? '').replace(/\s+/g, ' ').trim()
    const title = pick(/<title[^>]*>([\s\S]*?)<\/title>/i)
    const description = pick(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)/i) || pick(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']*)/i)
    const links = [...new Set([...html.matchAll(/href=["'](https?:\/\/[^"'#\s]+)["']/gi)].map((m) => m[1]).filter((h) => SOCIAL.test(h) && !/(share|sharer|intent|plugins|dialog)/i.test(h)))].slice(0, 25)
    const text = html.replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim().slice(0, 6000)
    const emails = [...new Set((text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) ?? []).filter((e) => !/\.(png|jpe?g|gif|webp|svg)$/i.test(e)).map((e) => e.toLowerCase()))].slice(0, 6)
    const phones = [...new Set((text.match(/(?:\+91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}/g) ?? []).map((p) => p.replace(/\s|-/g, '')))].slice(0, 6)
    return { ok: true, url: r.url || url, title, description, links, emails, phones, text }
  } catch (e) {
    return { ok: false, url, error: (e as Error).name === 'AbortError' ? 'Website took more than 20 seconds' : 'Website did not open' }
  } finally {
    clearTimeout(t)
  }
}

// ---------- B. the AI's answer ----------
function parseJson(text: string): Record<string, unknown> | null {
  const t = text.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim()
  const a = t.indexOf('{')
  const b = t.lastIndexOf('}')
  if (a < 0 || b <= a) return null
  try {
    return JSON.parse(t.slice(a, b + 1))
  } catch {
    return null
  }
}

// ---------- clean the answer ----------
const strip = (v: unknown): unknown =>
  typeof v === 'string'
    ? v.replace(/<\/?(cite|b|i|span|a|p|br|sup|strong|em|u|div)[^>]*>/gi, '').replace(/\s+/g, ' ').trim()
    : Array.isArray(v)
      ? v.map(strip)
      : v && typeof v === 'object'
        ? Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, strip(x)]))
        : v
const isUrl = (u: unknown) => typeof u === 'string' && /^https?:\/\/\S+$/i.test(u)
const strs = (v: unknown, max: number) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim()).slice(0, max) : [])
function cleanResult(raw: Record<string, unknown>) {
  const r = strip(raw) as Record<string, any>
  r.profiles = (Array.isArray(r.profiles) ? r.profiles : []).filter((p: any) => p && isUrl(p.url)).slice(0, 15)
  r.news = (Array.isArray(r.news) ? r.news : []).filter((n: any) => n && String(n.title ?? '').trim()).map((n: any) => ({ ...n, url: isUrl(n.url) ? n.url : '' })).slice(0, 8)
  r.not_found = strs(r.not_found, 20)
  if (r.business && Array.isArray(r.business.listings)) r.business.listings = r.business.listings.filter((x: any) => x && isUrl(x.url)).slice(0, 10)
  if (r.business) r.business.products = strs(r.business.products, 12)
  if (r.person) {
    r.person.skills = strs(r.person.skills, 12)
    r.person.achievements = strs(r.person.achievements, 10)
  }
  if (r.personal) {
    r.personal.content_topics = strs(r.personal.content_topics, 10)
    r.personal.public_interests = strs(r.personal.public_interests, 10)
    r.personal.media_mentions = strs(r.personal.media_mentions, 10)
  }
  if (r.basic) {
    r.basic.public_emails = strs(r.basic.public_emails, 6)
    r.basic.public_phones = strs(r.basic.public_phones, 6)
  }
  delete r.fit
  delete r.talking_points
  return r
}

// ---------- C. quick links ----------
function quickLinks(name: string, company: string, phone: string, email: string, site: string) {
  const who = [name, company].filter(Boolean).join(' ').trim()
  const q = encodeURIComponent
  const links: { label: string; url: string }[] = []
  if (who) {
    links.push({ label: 'Google search', url: `https://www.google.com/search?q=${q(who)}` })
    links.push({ label: 'LinkedIn people', url: `https://www.linkedin.com/search/results/people/?keywords=${q(who)}` })
    links.push({ label: 'Meta Ad Library (ads running in India)', url: `https://www.facebook.com/ads/library/?active_status=active&ad_type=all&country=IN&q=${q(company || name)}&search_type=keyword_unordered` })
    links.push({ label: 'Instagram', url: `https://www.google.com/search?q=${q(`${who} site:instagram.com`)}` })
    links.push({ label: 'Facebook', url: `https://www.facebook.com/search/top?q=${q(who)}` })
    links.push({ label: 'YouTube', url: `https://www.youtube.com/results?search_query=${q(who)}` })
  }
  if (site) {
    try {
      links.push({ label: 'Google Ads Transparency', url: `https://adstransparency.google.com/?region=IN&domain=${q(new URL(site).hostname.replace(/^www\./, ''))}` })
    } catch {
      /* no domain */
    }
  }
  if (phone) {
    links.push({ label: 'WhatsApp', url: `https://wa.me/${phone.replace(/\D/g, '')}` })
    links.push({ label: 'Google the phone number', url: `https://www.google.com/search?q=${q(`"${phone}"`)}` })
  }
  if (email) links.push({ label: 'Google the email', url: `https://www.google.com/search?q=${q(`"${email}"`)}` })
  if (site) links.push({ label: 'Website', url: site })
  return links
}

/** one research run: does the work and saves it on the row */
async function research(admin: SupabaseClient, id: string) {
  const { data: row } = await admin.from('lead_research').select('id, tenant_id, lead_id, attempts').eq('id', id).maybeSingle()
  if (!row) return
  const fail = (error: string) => admin.from('lead_research').update({ status: 'failed', error, finished_at: new Date().toISOString() }).eq('id', id)
  try {
    const { data: lead } = await admin.from('leads').select('first_name, last_name, phone, email, city, extra, funnel_id').eq('id', row.lead_id).maybeSingle()
    if (!lead) return void (await fail('Lead not found.'))
    const route = await aiRoute(admin, row.tenant_id)
    const why = cannotStart(route)
    if (why) return void (await fail(why))

    // 1. clean the input
    const name = [lead.first_name, lead.last_name].filter(Boolean).join(' ').trim()
    const phone = cleanPhone(lead.phone)
    const email = String(lead.email ?? '').trim().toLowerCase()
    const domain = email.includes('@') ? email.split('@')[1] : ''
    const company = domain && !FREE_MAIL.has(domain) ? domain : ''
    const extra = (lead.extra ?? {}) as Record<string, unknown>
    const siteField = Object.entries(extra).find(([k, v]) => /^(website|web_site|site|company_website|url)$/i.test(k.trim()) && typeof v === 'string')?.[1] as string | undefined
    const site = cleanSite(siteField ?? '') || (company ? `https://${company}` : '')

    // A. the website
    const web = site ? await openSite(site) : null

    const prompt = [
      'RESEARCH THIS LEAD:',
      `Name: ${name || 'not given'}`,
      `Phone: ${phone || 'not given'}`,
      `Email: ${email || 'not given'} ${email ? (company ? `(company email domain: ${company})` : '(personal email)') : ''}`,
      `Website: ${site || 'not given'}`,
      lead.city ? `City (from our form): ${lead.city}` : '',
      '',
      web?.ok
        ? [`WEBSITE (opened by us): ${web.url}`, `Title: ${web.title}`, `Description: ${web.description}`, `Links found on it: ${web.links.join(', ') || 'none'}`, `Emails on it: ${web.emails.join(', ') || 'none'}`, `Phones on it: ${web.phones.join(', ') || 'none'}`, `Page text: ${web.text.slice(0, 4500)}`].join('\n')
        : web
          ? `WEBSITE ${web.url} did not open (${web.error}).`
          : 'No website given.',
      '',
      'Use web search well: search the name with the company / city / email domain, the phone number in quotes, the email in quotes, "site:linkedin.com/in", "site:instagram.com", "site:facebook.com", "site:youtube.com", Justdial / IndiaMART / Google Maps for the business, and news / podcasts / interviews.',
      SHAPE,
    ]
      .filter((x) => x !== '')
      .join('\n')

    // B. the AI order: Gemini with Google Search, then Claude with web search when Gemini is busy / fails
    const { out, parsed } = await askAi(admin, row.tenant_id, route, prompt)
    const result = cleanResult(parsed)
    if (!result.summary && !result.person?.name && !result.business?.name) throw new Error('Could not finish this research. Please try again.')

    // C. quick links, the headline
    const comp = String(result.business?.name || result.person?.company || company || '')
    const headline = [result.person?.role, comp, result.person?.city || result.business?.city || lead.city].filter((x) => x && String(x).trim()).join(' · ') || null
    await admin
      .from('lead_research')
      .update({
        status: 'done',
        result,
        sources: out.sources,
        website: web,
        quick_links: quickLinks(name, comp, phone, email, site),
        search_used: out.searchUsed,
        headline,
        error: null,
        finished_at: new Date().toISOString(),
      })
      .eq('id', id)
  } catch (e) {
    const msg = (e as Error).message || 'Could not finish this research. Please try again.'
    // 2 tries
    if ((row.attempts ?? 1) < 2) {
      await admin.from('lead_research').update({ attempts: (row.attempts ?? 1) + 1, error: msg }).eq('id', id)
      return research(admin, id)
    }
    await fail(msg)
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ error: 'Use POST' }, 405)
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })
  const b = await req.json().catch(() => ({}))
  if (b.action !== 'start') return json({ error: 'Unknown action' }, 400)

  const auth = req.headers.get('Authorization') ?? ''
  const asCaller = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } })
  const { data: me } = await asCaller.auth.getUser()
  if (!me.user) return json({ error: 'Please log in again.' }, 401)
  // the caller must be able to see the lead
  const { data: lead } = await asCaller.from('leads').select('id, tenant_id, funnel_id').eq('id', String(b.lead_id)).maybeSingle()
  if (!lead) return json({ error: 'Lead not found.' }, 404)

  // a run already going for this lead
  const since = new Date(Date.now() - 4 * 60_000).toISOString()
  const { data: going } = await admin.from('lead_research').select('id, status').eq('lead_id', lead.id).in('status', ['queued', 'running']).gte('created_at', since).order('created_at', { ascending: false }).limit(1).maybeSingle()
  if (going) return json({ id: going.id, status: going.status })

  // no AI connected / turned off / limit used up: don't start
  const why = cannotStart(await aiRoute(admin, lead.tenant_id))
  if (why) return json({ error: why }, 400)
  const { data: member } = await admin.from('tenant_members').select('id').eq('tenant_id', lead.tenant_id).eq('user_id', me.user.id).maybeSingle()
  const { data: row, error } = await admin
    .from('lead_research')
    .insert({ tenant_id: lead.tenant_id, lead_id: lead.id, status: 'running', attempts: 1, requested_by: member?.id ?? null, started_at: new Date().toISOString() })
    .select('id, status')
    .single()
  if (error || !row) return json({ error: error?.message ?? 'Could not start the research.' }, 500)
  EdgeRuntime.waitUntil(research(admin, row.id))
  return json({ id: row.id, status: row.status })
})
