// sheet-sync: Google Sheets that come into the CRM by themselves (public.sheet_syncs), every 30 minutes from the cron sheet-sync
// (POST + header x-cron-secret = public.workflow_cron_secret()). Body { dry: true } answers what it would do and changes nothing.
//
//   manual_access  "Manual Access of Courses (Responses)" (a Google Form's responses): each payment by bank / UPI is put on the
//                  student's course (the ₹0 course TagMango gave, else a new purchase), marked Manual → public.sheet_manual_sync
//   inner_circle   "Inner Circle - Payments Tracker" (a tab per year: tabs = '{2026:<gid>,2027:<gid>}'): each person's Inner Circle
//                  subscription and the payments in its Bank / Amount / Date columns → public.sheet_ic_sync
//
// The sheet must be shared "Anyone with the link: Viewer" (read as CSV). Rows already in are never added twice.
import { createClient } from 'npm:@supabase/supabase-js@2.49.4'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
type Sync = { id: string; tenant_id: string; kind: 'manual_access' | 'inner_circle'; url: string; tabs: string[] }

/** RFC 4180 CSV (quoted cells may hold commas, quotes and new lines) */
function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let q = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (q) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          cell += '"'
          i++
        } else q = false
      } else cell += c
    } else if (c === '"') q = true
    else if (c === ',') {
      row.push(cell)
      cell = ''
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
    } else cell += c
  }
  if (cell !== '' || row.length) {
    row.push(cell)
    rows.push(row)
  }
  return rows
}

const MON: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 }
const pad = (n: number) => String(n).padStart(2, '0')
/** "10-Feb-2026", "29 Aug 2027", "3/22/2026" (US, as the form writes it), "2026-02-10" → 2026-02-10; else '' */
function day(raw: string): string {
  // a mistyped year (27-Nov-20226) → 2026
  const v = raw.trim().replace(/(\D)20(\d)(\d{2})$/, (_, a, _b, yy) => `${a}20${yy}`)
  let m = v.match(/^(\d{1,2})[-\s/.]([A-Za-z]{3})[A-Za-z]*[-\s/.,]+(\d{4})$/)
  if (m && MON[m[2].toLowerCase()]) return `${m[3]}-${pad(MON[m[2].toLowerCase()])}-${pad(Number(m[1]))}`
  m = v.match(/^([A-Za-z]{3})[A-Za-z]*\s+(\d{1,2}),?\s+(\d{4})$/)
  if (m && MON[m[1].toLowerCase()]) return `${m[3]}-${pad(MON[m[1].toLowerCase()])}-${pad(Number(m[2]))}`
  m = v.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/)
  if (m) return `${m[3]}-${pad(Number(m[1]))}-${pad(Number(m[2]))}`
  m = v.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (m) return `${m[1]}-${m[2]}-${m[3]}`
  return ''
}
/** "3/22/2026 18:48:59" → "2026-03-22 18:48:59" */
function stamp(raw: string): string {
  const m = raw.trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2}):(\d{2})/)
  return m ? `${m[3]}-${pad(Number(m[1]))}-${pad(Number(m[2]))} ${pad(Number(m[4]))}:${m[5]}:${m[6]}` : ''
}
/** "999", "19,999", "19999+999", "2lakh", "1.18 lakh" → a number; '' when none */
function money(raw: string): string {
  const v = raw.toLowerCase().replace(/,/g, '').replace(/₹|rs\.?/g, '').trim()
  if (!v) return ''
  const lakh = v.match(/^([\d.]+)\s*(lakh|lac|l)$/)
  if (lakh) return String(Math.round(Number(lakh[1]) * 100000))
  const parts = v.split('+').map((x) => x.trim())
  if (parts.every((x) => /^\d+(\.\d+)?$/.test(x))) return String(parts.reduce((a, x) => a + Number(x), 0))
  return ''
}

/** what the team typed as the course → name patterns of the CRM's courses (first = the one paid for) */
function coursePats(course: string): string[] {
  const c = course.toLowerCase().replace(/’/g, "'")
  const out: string[] = []
  if (c.includes('inner') || /\b4m\b/.test(c)) out.push('Inner Circle')
  if (/\bma[am]\b/.test(c)) out.push(/ren|rewal|renw/.test(c) ? 'MAA\\): Renewal|12-Month' : '12-Month|MAA\\): Renewal')
  if (c.includes('money faster')) out.push('Money Faster')
  if (c.includes('money magnet')) out.push('Money Magnet')
  if (c.includes('dark med')) out.push('Dark Meditation')
  if (c.includes('ho') && (c.includes('pono') || c.includes('ponono'))) out.push(c.includes('job') ? 'Job Manifestation' : 'Ho.oponopono')
  if (/\bloa\b/.test(c)) out.push('Advanced Law')
  if (c.includes('nlp')) out.push('NLP')
  if (c.includes('vision')) out.push('VISION BOARD')
  if (c.includes('coach')) out.push('[Cc]oach')
  if (c.includes('dopamine')) out.push('Dopamine')
  if (c.includes('chakra')) out.push('Chakra')
  if (c.includes('12 month samp')) out.push('1 Year Edition')
  if (/samp|sadh|shadh|batch|bathc|bacth|bstch|^\d\d-\d\d batch/.test(c) && !c.includes('12 month')) {
    const m = c.match(/(\d\d)\s*(?:-+|to|- batch|-batch)\s*(?:batch\s*)?(\d\d)/)
    if (m && Number(m[2]) - Number(m[1]) >= 5) out.unshift(`Batches ${m[1]} to ${m[2]}|Edition \\(Batches \\d+ to ${m[2]}\\)`)
    else if (m) {
      out.unshift(`Batch ${m[1]}:`)
      out.push(`Batch ${m[2]}:`)
    } else {
      const n = c.match(/(\d\d)/)
      out.unshift(n ? `Batch ${n[1]}:` : 'Batch \\d+: Sampann|6 Month Edition')
    }
  }
  const mg = [...c.matchAll(/magic(?: book)?\s*(?:-|seson|season)?\s*(\d+)/g)].map((x) => x[1])
  for (const k of mg) out.push(`Season ${k}\\)`)
  if (c.includes('magic') && !mg.length) out.push('Magic of Gratitude')
  if (c.includes('gratitude') && c.includes('season 5')) out.push('Season 5\\)')
  // the Academy is the main course of a combined payment
  const maa = out.filter((x) => x.includes('12-Month') || x.includes('Renewal'))
  return [...maa, ...out.filter((x) => !maa.includes(x))]
}

const sheetId = (url: string) => url.match(/\/d\/([A-Za-z0-9_-]+)/)?.[1] ?? ''
async function readTab(url: string, gid: string) {
  const r = await fetch(`https://docs.google.com/spreadsheets/d/${sheetId(url)}/export?format=csv&gid=${gid}`, { redirect: 'follow' })
  if (!r.ok) throw new Error(r.status === 401 || r.status === 403 ? 'The sheet isn’t shared: set “Anyone with the link: Viewer”' : `Google answered ${r.status}`)
  const t = await r.text()
  if (/^\s*<!DOCTYPE html/i.test(t)) throw new Error('The sheet isn’t shared: set “Anyone with the link: Viewer”')
  return parseCsv(t)
}

function manualRows(rows: string[][]) {
  // Timestamp, Name, Email, Phone, Payment Snapshot, Course, Amount Paid, Remarks, Invoice Sent, Address, Remark, Access Given
  return rows
    .slice(1)
    .filter((r) => stamp(r[0] ?? ''))
    .map((r) => {
      const ts = stamp(r[0])
      const email = (r[2] ?? '').trim().toLowerCase()
      const course = (r[5] ?? '').replace(/\s+/g, ' ').trim()
      return {
        key: `${ts}|${email}`,
        ts,
        name: (r[1] ?? '').trim(),
        email,
        phone: (r[3] ?? '').replace(/\D/g, '').slice(-10),
        course,
        amt_raw: (r[6] ?? '').trim(),
        amt: money(r[6] ?? ''),
        acc: (r[11] ?? '').trim(),
        pats: coursePats(course),
      }
    })
}

function icRows(rows: string[][], tab: string) {
  // S no, Name, Mo. No., Email, Enrollment, Renewal, Payable, Old Due, Due Till Date, Renewal Amount, Paid Till Date, Pending, Remarks, then Bank / Amount / Date …
  return rows
    .slice(1)
    .filter((r) => (r[1] ?? '').trim() && day(r[4] ?? ''))
    .map((r) => {
      const pays: { bank: string; amount: string; date: string }[] = []
      for (let i = 13; i + 1 < r.length; i += 3) {
        const amount = money(r[i + 1] ?? '')
        if (amount && Number(amount) > 0) pays.push({ bank: (r[i] ?? '').trim(), amount, date: day(r[i + 2] ?? '') })
      }
      return {
        tab,
        name: r[1].trim(),
        phone: (r[2] ?? '').split('/')[0].replace(/\D/g, ''),
        email: (r[3] ?? '').trim(),
        start: day(r[4]),
        renewal: day(r[5] ?? ''),
        payable: money(r[6] ?? ''),
        paid: money(r[10] ?? ''),
        remark: (r[12] ?? '').trim(),
        pays,
      }
    })
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ ok: true, note: 'Use POST' })
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })
  const { data: secret } = await admin.rpc('workflow_cron_secret')
  if (!secret || req.headers.get('x-cron-secret') !== secret) return json({ error: 'Not allowed' }, 401)
  const body = (await req.json().catch(() => ({}))) as { dry?: boolean; kind?: string }
  const dry = !!body.dry

  const { data: syncs, error } = await admin.from('sheet_syncs').select('id, tenant_id, kind, url, tabs').eq('enabled', true)
  if (error) return json({ error: error.message }, 500)
  const out: Record<string, unknown>[] = []
  for (const s of (syncs ?? []) as Sync[]) {
    if (body.kind && body.kind !== s.kind) continue
    try {
      let result: unknown
      if (s.kind === 'manual_access') {
        const rows = manualRows(await readTab(s.url, s.tabs[0]?.split(':')[1] ?? '0'))
        const { data, error: e } = await admin.rpc('sheet_manual_sync', { p_tenant: s.tenant_id, p_rows: rows, p_dry: dry })
        if (e) throw new Error(e.message)
        result = data
      } else {
        const all: ReturnType<typeof icRows> = []
        for (const t of s.tabs.length ? s.tabs : ['Sheet:0']) {
          const [name, gid] = t.split(':')
          all.push(...icRows(await readTab(s.url, gid ?? '0'), name))
        }
        const { data, error: e } = await admin.rpc('sheet_ic_sync', { p_tenant: s.tenant_id, p_rows: all, p_dry: dry })
        if (e) throw new Error(e.message)
        result = data
      }
      if (!dry) await admin.from('sheet_syncs').update({ last_run_at: new Date().toISOString(), last_result: result, last_error: null }).eq('id', s.id)
      out.push({ kind: s.kind, result })
    } catch (e) {
      const msg = (e as Error).message
      if (!dry) await admin.from('sheet_syncs').update({ last_run_at: new Date().toISOString(), last_error: msg }).eq('id', s.id)
      out.push({ kind: s.kind, error: msg })
    }
  }
  return json({ ok: true, dry, out })
})
