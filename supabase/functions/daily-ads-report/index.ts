// daily-ads-report: yesterday's Meta ads summary sent on WhatsApp (HelloRix template daily_ads_report) to the numbers
// set in ads_daily_reports. Read only on Meta and the CRM; writes only its own log (ads_daily_report_runs).
//
//   cron (pg_cron 00:15 IST, header x-cron-secret):  { action: 'cron' }   → every active report not yet sent for yesterday
//   numbers only (workflow step Get ads report):  { action: 'build', tenant_id, day? }
//   test (header x-cron-secret):  { action: 'send', report_id, day?: 'YYYY-MM-DD', phone?, dry?: true }
//
// The 4 points, for the day (India time):
//   1. total spend = Facebook (every enabled Meta ad account, live from Meta) + Google Ads (google_insights, synced), with
//      GST (Meta: the account's gst_rate, else 18%; Google: 18%), and the split FB / Google
//   2. spend per funnel, with its FB / Google split (Meta ad set / campaign → funnel by funnel_ad_links; Google campaign →
//      funnel by funnel_google_links, a campaign linked to several funnels split equally among them, as the Funnel
//      report does; the rest "Not linked")
//   3. CPL per funnel = its total spend ÷ the funnel's leads created that day in the CRM
//   4. what changed: Meta's change history of the day (billing entries left out) + spend vs the day before
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2.49.4'
import { hellorixSend } from '../_shared/hellorix_wa.ts'

const V = 'v25.0'
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const inr = (n: number) => Math.round(n).toLocaleString('en-IN')
const addDays = (s: string, n: number) => new Date(Date.parse(`${s}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10)
const istToday = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
const label = (s: string) => new Date(`${s}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' })
/** one line for a WhatsApp template value: no new lines, tabs or long runs of spaces */
const line = (s: string) => s.replace(/[\r\n\t]+/g, ' ').replace(/ {2,}/g, ' ').trim().slice(0, 900) || '-'

async function proof(token: string, secret: string) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(token))
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, '0')).join('')
}
async function graphAll(path: string, params: Record<string, string>, token: string, appProof: string) {
  const out: Record<string, unknown>[] = []
  let next: string | undefined = `https://graph.facebook.com/${V}/${path}?${new URLSearchParams({ ...params, access_token: token, appsecret_proof: appProof, limit: '500' })}`
  for (let i = 0; next && i < 20; i++) {
    const r = await fetch(next)
    const d = await r.json().catch(() => ({}))
    if (!r.ok || d.error) throw new Error(d.error?.message ?? `Facebook error ${r.status}`)
    out.push(...((d.data ?? []) as Record<string, unknown>[]))
    next = d.paging?.next
  }
  return out
}

type Report = { id: string; tenant_id: string; phones: string[]; wa_account_id: string; template: string; language: string | null }

async function build(admin: SupabaseClient, tenantId: string, day: string) {
  const appSecret = (Deno.env.get('META_APP_SECRET') ?? '').trim()
  const { data: accs } = await admin
    .from('meta_ad_accounts')
    .select('act_id, name, integration_id, gst_rate, integrations!inner(is_enabled, status)')
    .eq('tenant_id', tenantId)
    .eq('is_enabled', true)
    .eq('integrations.is_enabled', true)
  const { data: links } = await admin.from('funnel_ad_links').select('funnel_id, campaign_id, adset_id').eq('tenant_id', tenantId)
  const byAdset = new Map<string, string>()
  const byCampaign = new Map<string, string>()
  for (const l of (links ?? []) as { funnel_id: string; campaign_id: string | null; adset_id: string | null }[]) {
    if (l.adset_id) byAdset.set(String(l.adset_id), l.funnel_id)
    else if (l.campaign_id) byCampaign.set(String(l.campaign_id), l.funnel_id)
  }
  const prev = addDays(day, -1)
  const spend = new Map<string, number>() // funnel id ('' = not linked) → Facebook spend on the day
  const gspend = new Map<string, number>() // funnel id ('' = not linked) → Google spend on the day
  let total = 0
  let totalPrev = 0
  let gstSum = 0
  const changes: string[] = []
  const errors: string[] = []
  const tokens = new Map<string, string>()
  for (const a of (accs ?? []) as { act_id: string; name: string; integration_id: string; gst_rate: number | null }[]) {
    try {
      if (!tokens.has(a.integration_id)) {
        const { data: t } = await admin.from('meta_tokens').select('access_token').eq('integration_id', a.integration_id).maybeSingle()
        tokens.set(a.integration_id, String(t?.access_token ?? ''))
      }
      const token = tokens.get(a.integration_id)!
      if (!token) continue
      const p = await proof(token, appSecret)
      const rows = await graphAll(`${a.act_id}/insights`, { level: 'adset', fields: 'campaign_id,adset_id,spend,date_start', time_range: JSON.stringify({ since: prev, until: day }), time_increment: '1' }, token, p)
      const gst = Number(a.gst_rate ?? 18) / 100
      for (const r of rows) {
        const s = Number(r.spend ?? 0)
        if (r.date_start === prev) {
          totalPrev += s
          continue
        }
        total += s
        gstSum += s * (1 + gst)
        const f = byAdset.get(String(r.adset_id)) ?? byCampaign.get(String(r.campaign_id)) ?? ''
        spend.set(f, (spend.get(f) ?? 0) + s)
      }
      // Meta's change history of the day (India time), billing entries left out
      const since = Math.floor(Date.parse(`${day}T00:00:00+05:30`) / 1000)
      const acts = await graphAll(`${a.act_id}/activities`, { since: String(since), until: String(since + 86400), fields: 'event_type,translated_event_type,object_name' }, token, p)
      for (const x of acts) {
        const t = String(x.event_type ?? '')
        if (/billing|funding|payment|refund|charge|spend_limit_reset/i.test(t)) continue
        changes.push(`${String(x.translated_event_type ?? t)}: ${String(x.object_name ?? '')}`.trim())
      }
    } catch (e) {
      errors.push(`${a.name}: ${(e as Error).message}`)
    }
  }
  const fbTotal = total
  // Google Ads: the synced campaign spend of the day (and the day before), to funnels by funnel_google_links
  let gTotal = 0
  try {
    const { data: gl } = await admin.from('funnel_google_links').select('funnel_id, campaign_id').eq('tenant_id', tenantId)
    const gFunnels = new Map<string, string[]>()
    for (const l of (gl ?? []) as { funnel_id: string; campaign_id: string }[]) gFunnels.set(String(l.campaign_id), [...(gFunnels.get(String(l.campaign_id)) ?? []), l.funnel_id])
    const { data: gi, error: ge } = await admin
      .from('google_insights')
      .select('day, campaign_id, spend')
      .eq('tenant_id', tenantId)
      .eq('level', 'campaign')
      .in('day', [prev, day])
    if (ge) throw new Error(ge.message)
    for (const r of (gi ?? []) as { day: string; campaign_id: string; spend: number | string | null }[]) {
      const s = Number(r.spend ?? 0)
      if (!s) continue
      if (r.day === prev) {
        totalPrev += s
        continue
      }
      gTotal += s
      gstSum += s * 1.18
      const fs = gFunnels.get(String(r.campaign_id)) ?? ['']
      for (const f of fs) gspend.set(f, (gspend.get(f) ?? 0) + s / fs.length)
    }
  } catch (e) {
    errors.push(`Google Ads: ${(e as Error).message}`)
  }
  total = fbTotal + gTotal
  // the funnels' names and their CRM leads of the day
  const ids = [...new Set([...spend.keys(), ...gspend.keys()])].filter(Boolean)
  const { data: funnels } = ids.length ? await admin.from('funnels').select('id, name').in('id', ids) : { data: [] }
  const name = new Map(((funnels ?? []) as { id: string; name: string }[]).map((f) => [f.id, f.name]))
  const leads = new Map<string, number>()
  for (const id of ids) {
    const { count } = await admin
      .from('leads')
      .select('id', { count: 'exact', head: true })
      .eq('tenant_id', tenantId)
      .eq('funnel_id', id)
      .gte('created_at', `${day}T00:00:00+05:30`)
      .lt('created_at', `${addDays(day, 1)}T00:00:00+05:30`)
    leads.set(id, count ?? 0)
  }
  const both = new Map<string, number>()
  for (const [f, s] of [...spend.entries(), ...gspend.entries()]) both.set(f, (both.get(f) ?? 0) + s)
  const list = [...both.entries()].filter(([, s]) => s >= 1).sort((x, y) => y[1] - x[1])
  const fname = (id: string) => (id ? (name.get(id) ?? 'Funnel') : 'Not linked to a funnel')
  /** "FB ₹754 + Google ₹600", or the one source it has */
  const split = (fb: number, g: number) =>
    fb >= 1 && g >= 1 ? `FB ₹${inr(fb)} + Google ₹${inr(g)}` : g >= 1 ? 'Google only' : 'FB only'
  const perFunnel = list.length ? list.map(([id, s]) => `${fname(id)} ₹${inr(s)} (${split(spend.get(id) ?? 0, gspend.get(id) ?? 0)})`).join(' · ') : 'No spend'
  const cpl = list.length
    ? list
        .map(([id, s]) => {
          if (!id) return `${fname(id)}: no CPL`
          const n = leads.get(id) ?? 0
          return n ? `${fname(id)} ₹${inr(s / n)} (${n} lead${n === 1 ? '' : 's'})` : `${fname(id)}: 0 leads`
        })
        .join(' · ')
    : '-'
  const pct = totalPrev > 0 ? Math.round(((total - totalPrev) / totalPrev) * 100) : null
  const vs = pct === null ? '' : ` Spend ${pct >= 0 ? 'up' : 'down'} ${Math.abs(pct)}% vs ${label(prev)}.`
  const what = changes.length
    ? `${changes.length} change${changes.length === 1 ? '' : 's'}: ${changes.slice(0, 4).join('; ')}${changes.length > 4 ? '…' : ''}.${vs}`
    : `No changes in campaigns, budget or ads.${vs}`
  const params = { '1': label(day), '2': `${inr(total)} (${split(fbTotal, gTotal)})`, '3': inr(gstSum), '4': line(perFunnel), '5': line(cpl), '6': line(what) }
  return { params, errors, total, totalPrev, fb: fbTotal, google: gTotal }
}

async function sendReport(admin: SupabaseClient, rep: Report, day: string, onlyPhone?: string, dry = false) {
  const built = await build(admin, rep.tenant_id, day)
  if (dry) return { day, ...built }
  const { data: acc } = await admin.from('integrations').select('config').eq('id', rep.wa_account_id).eq('tenant_id', rep.tenant_id).maybeSingle()
  const cfg = (acc?.config ?? {}) as Record<string, string>
  if (cfg.vendor !== 'hellorix') throw new Error('The report’s WhatsApp account is not a HelloRix account.')
  const sent: { phone: string; id?: string; error?: string }[] = []
  for (const phone of onlyPhone ? [onlyPhone] : rep.phones) {
    // kept in WhatsApp logs too, so it shows in Individual chat for that number (sent / delivered / read by HelloRix's webhook)
    const digits = String(phone).replace(/\D/g, '')
    const log = { tenant_id: rep.tenant_id, account_id: rep.wa_account_id, direction: 'out', phone: digits.length === 10 ? `91${digits}` : digits, lead_id: null, template: rep.template, params: built.params, source: 'app' }
    try {
      const r = await hellorixSend(cfg, phone, rep.template, built.params, { language: rep.language ?? 'en', reference: `ads-report:${day}` })
      sent.push({ phone, id: r.id })
      await admin.from('whatsapp_logs').insert({ ...log, body: r.text || null, status: 'sent', wati_id: r.id })
    } catch (e) {
      sent.push({ phone, error: (e as Error).message })
      await admin.from('whatsapp_logs').insert({ ...log, status: 'failed', error: (e as Error).message.slice(0, 300) })
    }
  }
  await admin.from('ads_daily_report_runs').insert({ report_id: rep.id, tenant_id: rep.tenant_id, day, params: built.params, sent, errors: built.errors, is_test: !!onlyPhone })
  if (!onlyPhone && sent.some((s) => s.id)) await admin.from('ads_daily_reports').update({ last_sent_for: day }).eq('id', rep.id)
  return { day, params: built.params, sent, errors: built.errors }
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'Use POST' }, 405)
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })
  const { data: secret } = await admin.rpc('workflow_cron_secret')
  if (!secret || req.headers.get('x-cron-secret') !== secret) return json({ error: 'Not allowed' }, 401)
  const b = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const yesterday = addDays(istToday(), -1)
  const cols = 'id, tenant_id, phones, wa_account_id, template, language'
  try {
    // the numbers only (a workflow's Get ads report step): { action: 'build', tenant_id, day? }
    if (b.action === 'build') {
      const day = /^\d{4}-\d{2}-\d{2}$/.test(String(b.day ?? '')) ? String(b.day) : yesterday
      return json({ day, ...(await build(admin, String(b.tenant_id ?? ''), day)) })
    }
    if (b.action === 'send') {
      const { data: rep } = await admin.from('ads_daily_reports').select(cols).eq('id', String(b.report_id ?? '')).maybeSingle()
      if (!rep) return json({ error: 'Report not found' }, 404)
      const day = /^\d{4}-\d{2}-\d{2}$/.test(String(b.day ?? '')) ? String(b.day) : yesterday
      return json(await sendReport(admin, rep as Report, day, b.phone ? String(b.phone) : undefined, b.dry === true))
    }
    // cron: every active report not yet sent for yesterday
    const { data: reps } = await admin.from('ads_daily_reports').select(cols).eq('is_active', true).or(`last_sent_for.is.null,last_sent_for.lt.${yesterday}`)
    const out = []
    for (const rep of (reps ?? []) as Report[]) out.push(await sendReport(admin, rep, yesterday).catch((e) => ({ id: rep.id, error: (e as Error).message })))
    return json({ day: yesterday, out })
  } catch (e) {
    return json({ error: (e as Error).message }, 500)
  }
})
