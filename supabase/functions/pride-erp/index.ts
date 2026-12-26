// pride-erp: Pride Computer Education's ERP (pridecomputer.com, MySQL pride_educare_v2 on AWS RDS), READ-ONLY.
// BizDock shows its Enquiry and Student lists straight from it: nothing is copied into Supabase, only SELECTs run.
//
//   POST { tenant_id, action: 'meta' }  → { branches, statuses, types, courses }
//   POST { tenant_id, action: 'enquiries' | 'students', from, to, branches[], exclude[], status, type, lead, course, q, report_id, page, per }
//        → { rows, total, month, sums }
//   POST { tenant_id, action: 'audience', kinds: ('enquiries' | 'students')[], courses[], branches[] | report_ids[] } → { total, rows: [{ name, phone, email }] }
//   POST { tenant_id, action: 'leave_alerts' }  → { rows: staff leave still Requested after its date (last 30 days) }
//   POST { tenant_id, action: 'report_count', report_id }  → { total, parts, tags }
//   POST { tenant_id, action: 'start_report', workflow_id } → { started }   (workflow "From a report": a run per person, no lead)
//   POST { tenant_id, action: 'sync_reports' } + x-cron-secret (every 30 min): a workflow with a start time (trigger start_at) is queued
//        just before it, every run due at that exact time (later waits count from it); after it, new people start, people who left stop
// Reports (public.erp_reports) keep only a name and the ERP ids ticked, or a filter (the default reports),
// plus lead tags: BizDock leads with one of those tags (imported / pasted lists) are in the report too.
// Who may: a member whose Leads visibility isn't "none" (public.erp_can); starting a workflow: workflows edit. Pride workspace only.
// Password: Supabase Vault 'pride_erp_db_pass' (read via public.erp_db_pass, service role only). Times in the ERP are UTC; shown in IST.
import { createClient } from 'npm:@supabase/supabase-js@2.49.4'
import mysql from 'npm:mysql2@3.11.3/promise'

const PRIDE_TENANT = 'cfdf9009-0f78-4041-83c1-1975ce98e234'
const DB = {
  host: Deno.env.get('PRIDE_ERP_DB_HOST') ?? 'pride.cswt6vuacjlm.ap-south-1.rds.amazonaws.com',
  port: Number(Deno.env.get('PRIDE_ERP_DB_PORT') ?? 3306),
  user: Deno.env.get('PRIDE_ERP_DB_USER') ?? 'pride_read_v1',
  database: Deno.env.get('PRIDE_ERP_DB_NAME') ?? 'pride_educare_v2',
}
// branches offered (franchise_master.franchise_type_id → predefined_master.name), as in the PHP reports
const BRANCH_TYPES = ['Pride Internal', 'Pride Franchise']
const IST = (col: string) => `DATE_ADD(${col}, INTERVAL 330 MINUTE)`
const ND = "IN ('N','n')"
const MAX_MEMBERS = 100000

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } })
const fail = (m: string, s = 400) => json({ error: m }, s)
const day = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null)
const nums = (v: unknown) => (Array.isArray(v) ? v : v == null || v === '' ? [] : [v]).map(Number).filter((n) => Number.isInteger(n) && n > 0)

type Kind = 'students' | 'enquiries' | 'all'
/** what narrows a list: the page's filters, a default report's filter, a ticked report's ids */
type Opts = {
  from?: string | null
  to?: string | null
  branches?: number[]
  exclude?: number[]
  status?: string
  type?: string
  lead?: string
  course?: string
  q?: string
  year?: number
  this_month?: boolean
  absent_days?: number
  /** absent: only those who did attend within this many days (still studying, not old students) */
  absent_within?: number
  ids?: number[] | null
}
type Body = Record<string, unknown> & { tenant_id?: string; action?: string }
type Report = { id: string; tenant_id: string; name: string; kind: Kind; filter: Record<string, unknown> | null; erp_ids: number[]; lead_tags: string[] | null }

const monthStartIst = () => `${new Date(Date.now() + 330 * 60000).toISOString().slice(0, 7)}-01`

/** WHERE (+ params) for the Enquiry list: not converted yet; deleted ones never */
function enqWhere(o: Opts): [string, unknown[]] {
  const dt = IST('COALESCE(s.enquired_on, s.created_date)')
  const w: string[] = [`s.is_delete ${ND}`, `COALESCE(s.enquiry_status_name,'') <> 'Converted'`]
  const p: unknown[] = []
  // an enquiry's branch; when the ERP left it empty, the person's own branches
  if (o.branches?.length)
    (w.push(
      `(s.enquiry_franchise_master_id IN (${o.branches.map(() => '?').join(',')}) OR (s.enquiry_franchise_master_id IS NULL AND (${o.branches.map(() => 'FIND_IN_SET(?, s.franchise_master_ids)').join(' OR ')})))`,
    ),
      p.push(...o.branches, ...o.branches.map(String)))
  if (o.exclude?.length)
    (w.push(
      `(COALESCE(s.enquiry_franchise_master_id, 0) NOT IN (${o.exclude.map(() => '?').join(',')}) AND (s.enquiry_franchise_master_id IS NOT NULL OR (${o.exclude.map(() => "NOT FIND_IN_SET(?, COALESCE(s.franchise_master_ids, ''))").join(' AND ')})))`,
    ),
      p.push(...o.exclude, ...o.exclude.map(String)))
  if (o.from) (w.push(`DATE(${dt}) >= ?`), p.push(o.from))
  if (o.to) (w.push(`DATE(${dt}) <= ?`), p.push(o.to))
  if (o.this_month) (w.push(`DATE(${dt}) >= ?`), p.push(monthStartIst()))
  if (o.year) (w.push(`YEAR(${dt}) = ?`), p.push(o.year))
  if (o.q) (w.push('(s.student_name LIKE ? OR s.phone LIKE ? OR s.whatsapp LIKE ? OR s.alternate_no LIKE ?)'), p.push(...Array(4).fill(`%${o.q}%`)))
  if (o.status) (w.push('s.enquiry_status_name = ?'), p.push(o.status))
  if (o.type) (w.push('s.enquiry_type = ?'), p.push(o.type))
  if (o.lead) (w.push('s.enquiry_lead = ?'), p.push(o.lead))
  if (o.ids) w.push(o.ids.length ? `s.student_master_id IN (${o.ids.map(Number).join(',')})` : '1=0')
  return [w.join(' AND '), p]
}

/** WHERE (+ params) for the Student list: converted students (as the ERP counts them); deleted ones never */
function stuWhere(o: Opts): [string, unknown[]] {
  const dt = IST('s.date_of_joining')
  const w: string[] = [`s.is_delete ${ND}`, `s.enquiry_status_name = 'Converted'`]
  const p: unknown[] = []
  if (o.branches?.length) (w.push(`(${o.branches.map(() => 'FIND_IN_SET(?, s.franchise_master_ids)').join(' OR ')})`), p.push(...o.branches.map(String)))
  if (o.exclude?.length) (w.push(o.exclude.map(() => 'NOT FIND_IN_SET(?, COALESCE(s.franchise_master_ids, \'\'))').join(' AND ')), p.push(...o.exclude.map(String)))
  if (o.from) (w.push(`DATE(${dt}) >= ?`), p.push(o.from))
  if (o.to) (w.push(`DATE(${dt}) <= ?`), p.push(o.to))
  if (o.year) (w.push(`YEAR(${dt}) = ?`), p.push(o.year))
  if (o.q) (w.push('(s.student_name LIKE ? OR s.phone LIKE ? OR s.whatsapp LIKE ? OR s.alternate_no LIKE ?)'), p.push(...Array(4).fill(`%${o.q}%`)))
  if (o.course) (w.push('FIND_IN_SET(?, s.course_master_ids)'), p.push(String(Number(o.course))))
  if (o.status === 'due') w.push('s.balance >= 1')
  if (o.status === 'paid') w.push('COALESCE(s.balance, 0) < 1')
  if (o.absent_days)
    (w.push('s.last_present_on < DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? DAY) AND s.last_present_on >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? DAY)'),
      p.push(o.absent_days, Math.max(o.absent_within ?? 180, o.absent_days + 1)))
  if (o.ids) w.push(o.ids.length ? `s.student_master_id IN (${o.ids.map(Number).join(',')})` : '1=0')
  return [w.join(' AND '), p]
}

/** a report as list options: its filter (default reports) or its ticked ids */
function reportOpts(r: Report): Opts {
  if (r.filter) {
    const f = r.filter
    return {
      status: typeof f.status === 'string' ? f.status : undefined,
      // since: from this date on (joined / enquired)
      from: day(f.since),
      year: Number(f.year) || undefined,
      this_month: f.this_month === true,
      absent_days: Number(f.absent_days) || undefined,
      absent_within: Number(f.absent_within) || undefined,
      branches: nums(f.branches),
      exclude: nums(f.exclude),
    }
  }
  return { ids: (r.erp_ids ?? []).map(Number) }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return fail('Use POST', 405)
  const body = (await req.json().catch(() => ({}))) as Body
  if (body.tenant_id !== PRIDE_TENANT) return fail('This list is only for the Pride workspace.', 403)
  const asCaller = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } },
  })
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })
  // the cron secret: BizDock's own jobs and checks (x-cron-secret); everyone else needs a login with Leads access
  const cron = req.headers.get('x-cron-secret')
  const byCron = !!cron && (await admin.rpc('workflow_cron_secret')).data === cron
  if (!byCron) {
    if (body.action === 'sync_reports') return fail('Not allowed', 403)
    const { data: me } = await asCaller.auth.getUser()
    if (!me.user) return fail('Please log in again.', 401)
    const { data: ok } = await asCaller.rpc('erp_can', { p_tenant: body.tenant_id })
    if (!ok) return fail('Your access doesn’t include leads.', 403)
    if (body.action === 'start_report') {
      const { data: can } = await asCaller.rpc('erp_workflow_can', { p_workflow: String(body.workflow_id ?? '') })
      if (!can) return fail('You can’t run this workflow.', 403)
    }
  }
  const password = Deno.env.get('PRIDE_ERP_DB_PASS') || ((await admin.rpc('erp_db_pass')).data as string | null)
  if (!password) return fail('The ERP database password isn’t set yet (Vault secret pride_erp_db_pass).', 500)

  const loadReport = async (id: unknown): Promise<Report | null> => {
    if (!id) return null
    const { data } = await admin.from('erp_reports').select('id, tenant_id, name, kind, filter, erp_ids, lead_tags').eq('id', String(id)).eq('tenant_id', PRIDE_TENANT).is('archived_at', null).maybeSingle()
    return (data as Report | null) ?? null
  }

  let db: Awaited<ReturnType<typeof mysql.createConnection>> | null = null
  try {
    db = await mysql.createConnection({ ...DB, password, connectTimeout: 10000, dateStrings: true, timezone: 'Z' })
    // read-only, whatever the user's grants: this session can't write
    await db.query('SET SESSION TRANSACTION READ ONLY')
    const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await db!.query(sql, params))[0] as T[]

    const brs = await q<{ id: number; name: string }>(
      `SELECT fm.franchise_master_id AS id, COALESCE(NULLIF(fm.branch_name,''), fm.short_name, fm.legal_name) AS name
         FROM franchise_master fm LEFT JOIN predefined_master pm ON pm.predefined_id = fm.franchise_type_id
        WHERE fm.is_delete ${ND} AND pm.name IN (${BRANCH_TYPES.map(() => '?').join(',')}) ORDER BY name`,
      BRANCH_TYPES,
    )

    /** everyone in a report, with what a message needs */
    const members = async (r: Report): Promise<Record<string, unknown>[]> => {
      // students + enquiries together: everyone once
      if (r.kind === 'all') {
        const [a, b] = [await members({ ...r, kind: 'students' }), await members({ ...r, kind: 'enquiries' })]
        const seen = new Set(a.map((m) => String(m.erp_id)))
        return [...a, ...b.filter((m) => !seen.has(String(m.erp_id)))]
      }
      const o = reportOpts(r)
      if (r.kind === 'enquiries') {
        const [w, p] = enqWhere(o)
        return q<Record<string, unknown>>(
          `SELECT s.student_master_id AS erp_id, s.student_name AS name, COALESCE(NULLIF(s.whatsapp,''), s.phone) AS phone, s.email,
                  s.enquiry_course_full_names AS course, s.enquiry_franchise_name AS branch, s.enquiry_status_name AS status, s.enquiry_net_amount AS amount
             FROM student_master_dashboard s WHERE ${w} LIMIT ${MAX_MEMBERS}`,
          p,
        )
      }
      const [w, p] = stuWhere(o)
      return q<Record<string, unknown>>(
        `SELECT s.student_master_id AS erp_id, s.student_name AS name, COALESCE(NULLIF(s.whatsapp,''), s.phone) AS phone, s.email,
                s.course_full_names AS course, s.franchise_names AS branch, s.total_payable AS fees, s.total_paid AS paid, s.balance
           FROM student_master_dashboard s WHERE ${w} LIMIT ${MAX_MEMBERS}`,
        p,
      )
    }
    /** BizDock leads with a tag linked to the report (an imported / pasted list), as report people */
    const tagLeads = async (r: Report): Promise<Record<string, unknown>[]> => {
      if (!r.lead_tags?.length) return []
      const out: Record<string, unknown>[] = []
      for (let from = 0; from < MAX_MEMBERS; from += 1000) {
        const { data, error } = await admin.from('leads').select('id, first_name, last_name, phone, whatsapp, email, city, tags')
          .eq('tenant_id', r.tenant_id).eq('is_archived', false).overlaps('tags', r.lead_tags).order('created_at').range(from, from + 999)
        if (error) throw new Error(error.message)
        for (const l of data ?? [])
          out.push({ erp_id: `lead:${l.id}`, name: [l.first_name, l.last_name].filter(Boolean).join(' '), phone: l.whatsapp || l.phone, email: l.email, status: (l.tags ?? []).filter((t: string) => r.lead_tags!.includes(t)).join(', ') })
        if ((data ?? []).length < 1000) break
      }
      return out
    }
    const clean = (v: unknown) => String(v ?? '').split(/<br\s*\/?>/i).map((x) => x.trim()).filter(Boolean).join(', ')
    /** a run's payload: the person's details become the message variables (name, first_name, phone…) */
    const payloadOf = (m: Record<string, unknown>, r: Report) => {
      const name = String(m.name ?? '').replace(/\s+/g, ' ').trim()
      const out: Record<string, string> = {
        erp_id: String(m.erp_id),
        erp_report: r.name,
        name,
        first_name: name.split(' ')[0] ?? '',
        // India numbers in the ERP are 10 digits
        phone: `+91${String(m.phone ?? '').replace(/\D/g, '').slice(-10)}`,
        email: String(m.email ?? ''),
        course: clean(m.course),
        branch: clean(m.branch),
      }
      for (const k of ['status', 'amount', 'fees', 'paid', 'balance']) if (m[k] != null) out[k] = String(m[k])
      return out
    }
    /** start a report workflow for those in the report who haven't had it; stop it for those who left */
    const runReport = async (wf: { id: string; tenant_id: string; nodes: unknown }, stopLeavers: boolean) => {
      const trig = ((wf.nodes as { id: string; data?: Record<string, unknown> }[]) ?? []).find((n) => n.id === 'trigger')?.data ?? {}
      const r = await loadReport(trig.report_id)
      if (!r) return { started: 0, stopped: 0, error: 'Pick the report on the trigger box first.' }
      const last10 = (m: Record<string, unknown>) => String(m.phone ?? '').replace(/\D/g, '').slice(-10)
      const erpPeople = (await members(r)).filter((m) => last10(m).length >= 10)
      // tagged leads too, once: a number already in the ERP list isn't messaged twice
      const phones = new Set(erpPeople.map(last10))
      const people = [...erpPeople, ...(await tagLeads(r)).filter((m) => last10(m).length >= 10 && !phones.has(last10(m)) && (phones.add(last10(m)), true))]
      const want = new Map(people.map((m) => [String(m.erp_id), m]))
      const { data: had } = await admin.from('workflow_runs').select('id, status, payload').eq('workflow_id', wf.id).eq('is_test', false)
      const seen = new Set((had ?? []).map((x) => String((x.payload as Record<string, unknown> | null)?.erp_id ?? '')))
      // the start time: runs queued before it wait for it (the runner picks a run up at its next_at)
      const startAt = typeof trig.start_at === 'string' && !isNaN(Date.parse(trig.start_at)) ? new Date(trig.start_at) : null
      const due = startAt && startAt.getTime() > Date.now() ? startAt.toISOString() : new Date().toISOString()
      const fresh = [...want.entries()].filter(([id]) => !seen.has(id)).map(([, m]) => ({ tenant_id: wf.tenant_id, workflow_id: wf.id, lead_id: null, payload: payloadOf(m, r), next_at: due }))
      // start time changed before it came: runs not begun yet move to it
      if (startAt && startAt.getTime() > Date.now())
        await admin.from('workflow_runs').update({ next_at: due }).eq('workflow_id', wf.id).eq('is_test', false).eq('status', 'queued').eq('node_id', 'trigger').neq('next_at', due)
      for (let i = 0; i < fresh.length; i += 500) {
        const { error } = await admin.from('workflow_runs').insert(fresh.slice(i, i + 500))
        if (error) throw new Error(error.message)
      }
      let stopped = 0
      if (stopLeavers) {
        const gone = (had ?? []).filter((x) => ['queued', 'waiting'].includes(x.status) && !want.has(String((x.payload as Record<string, unknown> | null)?.erp_id ?? ''))).map((x) => x.id)
        for (let i = 0; i < gone.length; i += 500) {
          await admin.from('workflow_runs').update({ status: 'stopped', error: `Left the report “${r.name}”.`, updated_at: new Date().toISOString() }).in('id', gone.slice(i, i + 500)).in('status', ['queued', 'waiting'])
        }
        stopped = gone.length
      }
      if (fresh.length) {
        // the runner picks them up now rather than at its next minute
        fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/workflow-runner`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-cron-secret': (await admin.rpc('workflow_cron_secret')).data as string },
          body: JSON.stringify({ action: 'cron' }),
        }).catch(() => {})
      }
      return { started: fresh.length, stopped, people: want.size }
    }

    // Webinar → Participants → Pride Student: the people of the ERP's Enquiry and / or Student lists (of some courses and
    // branches; none = all), or of some workflow reports, with what a webinar registration needs. Only reads, as everything here.
    if (body.action === 'audience') {
      const people: { name: string; phone: string; email: string }[] = []
      const seen = new Set<string>()
      const add = (name: unknown, phone: unknown, email: unknown) => {
        const ph = String(phone ?? '').replace(/\D/g, '').slice(-10)
        const em = String(email ?? '').trim().toLowerCase()
        const k = em || ph
        if (!k || seen.has(`e:${em}`) || seen.has(`p:${ph}`)) return
        if (em) seen.add(`e:${em}`)
        if (ph) seen.add(`p:${ph}`)
        if (people.length < MAX_MEMBERS) people.push({ name: clean(name), phone: String(phone ?? ''), email: em })
      }
      const reportIds = (Array.isArray(body.report_ids) ? body.report_ids : []).map(String).filter(Boolean)
      if (reportIds.length) {
        for (const id of reportIds) {
          const r = await loadReport(id)
          if (!r) continue
          for (const m of await members(r)) add(m.name, m.phone, m.email)
        }
        return json({ total: people.length, rows: people })
      }
      const kinds = (Array.isArray(body.kinds) ? body.kinds : [body.kind]).filter((k) => k === 'enquiries' || k === 'students') as ('enquiries' | 'students')[]
      const courses = nums(body.courses)
      const branches = brs.length ? nums(body.branches).filter((x) => brs.some((b) => b.id === x)) : []
      let total = 0
      for (const kind of kinds.length ? kinds : (['students'] as const)) {
        const enq = kind === 'enquiries'
        const [w, p] = enq ? enqWhere({ branches }) : stuWhere({ branches })
        let cw = courses.length ? ` AND (${courses.map(() => `FIND_IN_SET(?, s.${enq ? 'enquiry_course_master_ids' : 'course_master_ids'})`).join(' OR ')})` : ''
        let cp: unknown[] = courses.map(String)
        let tot: { n: number }[]
        try {
          tot = await q<{ n: number }>(`SELECT COUNT(*) AS n FROM student_master_dashboard s WHERE ${w}${cw}`, [...p, ...cp])
        } catch (e) {
          if (!enq || !/unknown column/i.test((e as Error).message)) throw e
          // no course ids on an enquiry: matched by the course's name in its course list (joined with <br>)
          const names = await q<{ name: string }>(`SELECT course_name AS name FROM course_master WHERE course_master_id IN (${courses.map(() => '?').join(',')})`, courses)
          cw = names.length
            ? ` AND (${names.map(() => "CONCAT('<br>', REPLACE(COALESCE(s.enquiry_course_full_names, ''), '<br />', '<br>'), '<br>', REPLACE(COALESCE(s.enquiry_course_names, ''), '<br />', '<br>'), '<br>') LIKE ?").join(' OR ')})`
            : ' AND 1=0'
          cp = names.map((n) => `%<br>${n.name.trim()}<br>%`)
          tot = await q<{ n: number }>(`SELECT COUNT(*) AS n FROM student_master_dashboard s WHERE ${w}${cw}`, [...p, ...cp])
        }
        total += Number(tot[0]?.n ?? 0)
        if (body.count) continue
        const rows = await q<{ name: string | null; phone: string | null; whatsapp: string | null; email: string | null }>(
          `SELECT s.student_name AS name, s.phone, s.whatsapp, s.email
             FROM student_master_dashboard s WHERE ${w}${cw} ORDER BY s.student_master_id LIMIT ?`,
          [...p, ...cp, MAX_MEMBERS],
        )
        for (const r of rows) add(r.name, r.phone || r.whatsapp, r.email)
      }
      return json({ total, rows: people })
    }
    if (body.action === 'meta') {
      const [types, courses] = await Promise.all([
        q<{ name: string }>(`SELECT DISTINCT enquiry_type AS name FROM student_master_dashboard WHERE is_delete ${ND} AND enquiry_type IS NOT NULL AND enquiry_type <> '' ORDER BY name`),
        q<{ id: number; name: string }>(`SELECT course_master_id AS id, course_name AS name FROM course_master WHERE is_delete ${ND} ORDER BY course_name`),
      ])
      return json({ branches: brs, statuses: ['Not Converted', 'Dis Satisfied'], types: types.map((x) => x.name), courses })
    }

    /** owner dashboard → Red Alerts: staff leave still "Requested" (not approved / rejected) after its date, last 30 days */
    if (body.action === 'leave_alerts') {
      const rows = await q<{ id: number; name: string; branch: string | null; leave_from: string; leave_to: string; applied: string; leave_type: string | null }>(
        `SELECT l.staff_attendance_leave_master_id AS id, TRIM(CONCAT(COALESCE(u.first_name,''),' ',COALESCE(u.last_name,''))) AS name,
                (SELECT GROUP_CONCAT(DISTINCT COALESCE(NULLIF(fm.branch_name,''), fm.short_name, fm.legal_name) ORDER BY sf.is_default DESC SEPARATOR ', ')
                   FROM staff_franchise_master sf JOIN franchise_master fm ON fm.franchise_master_id = sf.franchise_master_id
                  WHERE sf.staff_master_id = l.staff_master_id AND sf.is_delete ${ND}) AS branch,
                DATE(${IST('l.leave_start_date')}) AS leave_from, DATE(${IST('l.leave_end_date')}) AS leave_to,
                DATE(${IST('l.created_date')}) AS applied, l.leave_type
           FROM staff_attendance_leave_master l
           JOIN staff_master sm ON sm.staff_master_id = l.staff_master_id
           LEFT JOIN user u ON u.id = sm.user_id
          WHERE l.is_delete ${ND} AND l.status_id = 114
            AND DATE(${IST('l.leave_end_date')}) < DATE(${IST('UTC_TIMESTAMP()')})
            AND l.leave_end_date >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 30 DAY)
          ORDER BY l.leave_start_date DESC LIMIT 100`,
      )
      return json({ rows })
    }

    if (body.action === 'report_count') {
      const r = await loadReport(body.report_id)
      if (!r) return fail('This report doesn’t exist any more.', 404)
      // Students / Enquiries from the ERP, then the leads that came in with a linked tag (per tag)
      const count = async (k: 'students' | 'enquiries') => {
        const [w, p] = k === 'enquiries' ? enqWhere(reportOpts(r)) : stuWhere(reportOpts(r))
        return Number((await q<{ n: number }>(`SELECT COUNT(*) AS n FROM student_master_dashboard s WHERE ${w}`, p))[0]?.n ?? 0)
      }
      const kinds: ('students' | 'enquiries')[] = r.kind === 'all' ? ['students', 'enquiries'] : [r.kind]
      const parts: { label: string; n: number }[] = []
      for (const k of kinds) parts.push({ label: k === 'students' ? 'Students' : 'Enquiries', n: await count(k) })
      const lc = r.lead_tags?.length ? ((await admin.rpc('erp_report_lead_counts', { p_id: r.id })).data as { total: number; tags: { label: string; n: number }[] } | null) : null
      // students and enquiries never overlap (converted vs not); tagged leads counted once each
      const total = parts.reduce((t, x) => t + x.n, 0) + Number(lc?.total ?? 0)
      return json({ total, kind: r.kind, parts, tags: lc?.tags ?? [], lead_tags: r.lead_tags ?? [] })
    }

    if (body.action === 'start_report') {
      const { data: wf } = await admin.from('workflows').select('id, tenant_id, nodes, trigger_type, is_active, archived_at').eq('id', String(body.workflow_id ?? '')).eq('tenant_id', PRIDE_TENANT).maybeSingle()
      if (!wf || wf.archived_at) return fail('This workflow doesn’t exist any more.', 404)
      if (wf.trigger_type !== 'erp_report') return fail('Only a "From a report" workflow can be started this way.')
      if (!wf.is_active) return fail('Save the workflow and turn it On first.')
      const res = await runReport(wf, false)
      return res.error ? fail(res.error) : json(res)
    }

    if (body.action === 'sync_reports') {
      if (!byCron) return fail('Not allowed', 403)
      const { data: wfs } = await admin.from('workflows').select('id, tenant_id, nodes').eq('tenant_id', PRIDE_TENANT).eq('trigger_type', 'erp_report').eq('is_active', true).is('archived_at', null)
      const out: unknown[] = []
      for (const wf of wfs ?? []) {
        const trig = ((wf.nodes as { id: string; data?: Record<string, unknown> }[]) ?? []).find((n) => n.id === 'trigger')?.data ?? {}
        const at = typeof trig.start_at === 'string' ? Date.parse(trig.start_at) : NaN
        if (!isNaN(at)) {
          // queued 40 minutes ahead (the sync runs every 30 minutes), so every run is waiting when the start time comes
          if (at - Date.now() > 40 * 60_000) continue
        } else {
          // no start time (older workflows): only once started with the Start button
          const { count } = await admin.from('workflow_runs').select('id', { count: 'exact', head: true }).eq('workflow_id', wf.id).eq('is_test', false)
          if (!count) continue
        }
        out.push({ workflow: wf.id, ...(await runReport(wf, true)) })
      }
      return json({ synced: out })
    }

    const per = Math.min(Math.max(Number(body.per) || 10, 10), 200)
    const page = Math.max(Number(body.page) || 1, 1)
    const okBr = (ids: number[]) => ids.filter((x) => brs.some((b) => b.id === x))
    const report = body.report_id ? await loadReport(body.report_id) : null
    if (body.report_id && !report) return fail('This report doesn’t exist any more.', 404)
    const o: Opts = {
      ...(report ? reportOpts(report) : {}),
      // a report's own start date stays unless the page's date is later
      from: [day(body.from), report ? reportOpts(report).from : null].filter(Boolean).sort().pop() ?? null,
      to: day(body.to),
      branches: okBr(nums(body.branches ?? body.branch)),
      exclude: okBr(nums(body.exclude)),
      status: typeof body.status === 'string' && body.status ? body.status : report ? reportOpts(report).status : undefined,
      type: typeof body.type === 'string' ? body.type : undefined,
      lead: typeof body.lead === 'string' ? body.lead : undefined,
      course: typeof body.course === 'string' ? body.course : undefined,
      q: String(body.q ?? '').trim().slice(0, 60) || undefined,
    }
    // a default report's own branches still apply on top of the page's
    if (report?.filter) {
      const ro = reportOpts(report)
      if (ro.branches?.length) o.branches = o.branches?.length ? o.branches.filter((b) => ro.branches!.includes(b)) : ro.branches
      if (ro.exclude?.length) o.exclude = [...new Set([...(o.exclude ?? []), ...ro.exclude])]
    }
    // the cards: this month, with the page's branches only
    const brOnly: Opts = { branches: o.branches, exclude: o.exclude }
    const monthStart = monthStartIst()
    const [ew, ep] = enqWhere(brOnly)
    const admW: string[] = [`e.is_delete ${ND}`, `DATE(${IST('e.created_date')}) >= ?`]
    const admP: unknown[] = [monthStart]
    if (o.branches?.length) (admW.push(`e.franchise_master_id IN (${o.branches.map(() => '?').join(',')})`), admP.push(...o.branches))
    if (o.exclude?.length) (admW.push(`COALESCE(e.franchise_master_id, 0) NOT IN (${o.exclude.map(() => '?').join(',')})`), admP.push(...o.exclude))
    const admissions = q<{ n: number }>(`SELECT COUNT(DISTINCT e.student_master_id) AS n FROM enroll_master_dashboard e WHERE ${admW.join(' AND ')}`, admP)

    if (body.action === 'enquiries') {
      if (report && report.kind !== 'enquiries') return fail('That report is a student report.')
      const dt = IST('COALESCE(s.enquired_on, s.created_date)')
      const [w, p] = enqWhere(o)
      const [rows, tot, mEnq, mAdm] = await Promise.all([
        q(
          `SELECT s.student_master_id AS id, s.student_name AS name, s.phone, s.whatsapp, s.alternate_no, s.email,
                  ${dt} AS enquired_at, s.enquiry_course_full_names AS course, s.enquiry_course_names AS course_short,
                  s.enquiry_source AS source, s.enquiry_lead, s.enquiry_type, s.enquiry_status_name AS status,
                  s.enquiry_taken_by_name AS taken_by, s.enquiry_franchise_name AS branch, s.enquiry_net_amount AS amount,
                  ${IST('s.last_enquiry_followup_called_date')} AS last_followup_at, s.last_enquiry_followup_comment AS last_comment,
                  s.last_enquiry_followup_called_by_name AS last_followup_by, s.last_enquiry_followup_expected_date AS expected_on,
                  s.last_enquiry_followup_next_call_date AS next_call
             FROM student_master_dashboard s WHERE ${w} ORDER BY ${dt} DESC LIMIT ? OFFSET ?`,
          [...p, per, (page - 1) * per],
        ),
        q<{ n: number }>(`SELECT COUNT(*) AS n FROM student_master_dashboard s WHERE ${w}`, p),
        q<{ n: number }>(`SELECT COUNT(*) AS n FROM student_master_dashboard s WHERE ${ew} AND DATE(${dt}) >= ?`, [...ep, monthStart]),
        admissions,
      ])
      return json({ rows, total: Number(tot[0]?.n ?? 0), month: { enquiries: Number(mEnq[0]?.n ?? 0), admissions: Number(mAdm[0]?.n ?? 0) } })
    }

    if (body.action === 'students') {
      if (report && report.kind !== 'students') return fail('That report is an enquiry report.')
      const dt = IST('s.date_of_joining')
      const [w, p] = stuWhere(o)
      const [rows, tot, sums, mAdm] = await Promise.all([
        q(
          `SELECT s.student_master_id AS id, s.student_name AS name, s.phone, s.whatsapp, s.alternate_no, s.email,
                  ${dt} AS joined_at, s.course_full_names AS course, s.course_names AS course_short, s.franchise_names AS branch,
                  s.total_payable, s.total_paid, s.balance, ${IST('s.last_receipt_paid_on')} AS last_paid_at, s.last_receipt_paid_amount AS last_paid_amount,
                  ${IST('s.last_present_on')} AS last_present_at
             FROM student_master_dashboard s WHERE ${w} ORDER BY s.date_of_joining IS NULL, ${dt} DESC, s.student_master_id DESC LIMIT ? OFFSET ?`,
          [...p, per, (page - 1) * per],
        ),
        q<{ n: number }>(`SELECT COUNT(*) AS n FROM student_master_dashboard s WHERE ${w}`, p),
        q<{ payable: number; paid: number; balance: number }>(
          `SELECT COALESCE(SUM(s.total_payable),0) AS payable, COALESCE(SUM(s.total_paid),0) AS paid, COALESCE(SUM(GREATEST(s.balance,0)),0) AS balance FROM student_master_dashboard s WHERE ${w}`,
          p,
        ),
        admissions,
      ])
      return json({ rows, total: Number(tot[0]?.n ?? 0), sums: sums[0] ?? null, month: { admissions: Number(mAdm[0]?.n ?? 0) } })
    }
    return fail('Unknown action')
  } catch (e) {
    const m = (e as Error).message ?? String(e)
    return fail(/access denied/i.test(m) ? 'The ERP database refused the login (check the ERP password).' : `ERP database: ${m}`, 502)
  } finally {
    await db?.end().catch(() => {})
  }
})
