// pride-erp: Pride Computer Education's ERP (pridecomputer.com, MySQL pride_educare_v2 on AWS RDS), READ-ONLY.
// BizDock shows its Enquiry and Student lists straight from it: nothing is copied into Supabase, only SELECTs run.
//
//   POST { tenant_id, action: 'meta' }                     → { branches, statuses }
//   POST { tenant_id, action: 'enquiries' | 'students', from, to, branch, status, q, page, per }
//                                                           → { rows, total, counts }
// Who may: a member of the workspace whose Leads visibility isn't "none" (public.erp_can), Pride workspace only.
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
// branches shown (franchise_master.franchise_type_id → predefined_master.name), as in the PHP reports
const BRANCH_TYPES = ['Pride Internal', 'Pride Franchise']
const IST = (col: string) => `DATE_ADD(${col}, INTERVAL 330 MINUTE)`
const ND = "IN ('N','n')"

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } })
const fail = (m: string, s = 400) => json({ error: m }, s)
const day = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null)

type Body = { tenant_id?: string; action?: string; from?: string; to?: string; branch?: string; status?: string; type?: string; lead?: string; course?: string; q?: string; page?: number; per?: number }

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return fail('Use POST', 405)
  const body = (await req.json().catch(() => ({}))) as Body
  if (body.tenant_id !== PRIDE_TENANT) return fail('This list is only for the Pride workspace.', 403)
  const asCaller = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } },
  })
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })
  // the cron secret lets BizDock's own checks call it (x-cron-secret); everyone else needs a login with Leads access
  const cron = req.headers.get('x-cron-secret')
  const byCron = !!cron && (await admin.rpc('workflow_cron_secret')).data === cron
  if (!byCron) {
    const { data: me } = await asCaller.auth.getUser()
    if (!me.user) return fail('Please log in again.', 401)
    const { data: ok } = await asCaller.rpc('erp_can', { p_tenant: body.tenant_id })
    if (!ok) return fail('Your access doesn’t include leads.', 403)
  }
  // the read-only MySQL user's password: Supabase Vault (secret 'pride_erp_db_pass'), or the PRIDE_ERP_DB_PASS secret
  const password = Deno.env.get('PRIDE_ERP_DB_PASS') || ((await admin.rpc('erp_db_pass')).data as string | null)
  if (!password) return fail('The ERP database password isn’t set yet (Vault secret pride_erp_db_pass).', 500)

  let db: Awaited<ReturnType<typeof mysql.createConnection>> | null = null
  try {
    db = await mysql.createConnection({ ...DB, password, connectTimeout: 10000, dateStrings: true, timezone: 'Z' })
    // read-only, whatever the user's grants: this session can't write
    await db.query('SET SESSION TRANSACTION READ ONLY')
    const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await db!.query(sql, params))[0] as T[]

    const [brs] = await Promise.all([
      q<{ id: number; name: string }>(
        `SELECT fm.franchise_master_id AS id, COALESCE(NULLIF(fm.branch_name,''), fm.short_name, fm.legal_name) AS name
           FROM franchise_master fm LEFT JOIN predefined_master pm ON pm.predefined_id = fm.franchise_type_id
          WHERE fm.is_delete ${ND} AND pm.name IN (${BRANCH_TYPES.map(() => '?').join(',')}) ORDER BY name`,
        BRANCH_TYPES,
      ),
    ])
    const brIds = brs.map((b) => b.id)
    if (!brIds.length) return json({ rows: [], total: 0, branches: [] })

    if (body.action === 'meta') {
      const [types, courses] = await Promise.all([
        q<{ name: string }>(`SELECT DISTINCT enquiry_type AS name FROM student_master_dashboard WHERE is_delete ${ND} AND enquiry_type IS NOT NULL AND enquiry_type <> '' ORDER BY name`),
        q<{ id: number; name: string }>(`SELECT course_master_id AS id, course_name AS name FROM course_master WHERE is_delete ${ND} ORDER BY course_name`),
      ])
      return json({ branches: brs, statuses: ['Not Converted', 'Dis Satisfied'], types: types.map((x) => x.name), courses })
    }

    const per = Math.min(Math.max(Number(body.per) || 10, 10), 200)
    const page = Math.max(Number(body.page) || 1, 1)
    const from = day(body.from)
    const to = day(body.to)
    const branch = body.branch && brIds.includes(Number(body.branch)) ? Number(body.branch) : null
    const text = String(body.q ?? '').trim().slice(0, 60)
    // no branch picked = every record, as the ERP's own lists count (a branch picked = just that one)
    const ids = branch ? [branch] : []
    const inBr = (col: string) => (branch ? `${col} = ?` : '1=1')
    // this month (IST), as the ERP's cards count
    const now = new Date(Date.now() + 330 * 60000)
    const monthStart = `${now.toISOString().slice(0, 7)}-01`

    if (body.action === 'enquiries') {
      // the ERP's Enquiry list: enquiries not converted yet (converted ones are students); deleted ones never
      const dt = IST('COALESCE(s.enquired_on, s.created_date)')
      const w: string[] = [`s.is_delete ${ND}`, `COALESCE(s.enquiry_status_name,'') <> 'Converted'`, inBr('s.enquiry_franchise_master_id')]
      const p: unknown[] = [...ids]
      if (from) (w.push(`DATE(${dt}) >= ?`), p.push(from))
      if (to) (w.push(`DATE(${dt}) <= ?`), p.push(to))
      if (text) (w.push('(s.student_name LIKE ? OR s.phone LIKE ? OR s.whatsapp LIKE ? OR s.alternate_no LIKE ?)'), p.push(`%${text}%`, `%${text}%`, `%${text}%`, `%${text}%`))
      if (body.status) (w.push('s.enquiry_status_name = ?'), p.push(body.status))
      if (body.type) (w.push('s.enquiry_type = ?'), p.push(body.type))
      if (body.lead) (w.push('s.enquiry_lead = ?'), p.push(body.lead))
      const base = `FROM student_master_dashboard s WHERE ${w.join(' AND ')}`
      const [rows, tot, month] = await Promise.all([
        q(
          `SELECT s.student_master_id AS id, s.student_name AS name, s.phone, s.whatsapp, s.alternate_no, s.email,
                  ${dt} AS enquired_at, s.enquiry_course_full_names AS course, s.enquiry_course_names AS course_short,
                  s.enquiry_source AS source, s.enquiry_lead, s.enquiry_type, s.enquiry_status_name AS status,
                  s.enquiry_taken_by_name AS taken_by, s.enquiry_franchise_name AS branch, s.enquiry_net_amount AS amount,
                  ${IST('s.last_enquiry_followup_called_date')} AS last_followup_at, s.last_enquiry_followup_comment AS last_comment,
                  s.last_enquiry_followup_called_by_name AS last_followup_by, s.last_enquiry_followup_expected_date AS expected_on,
                  s.last_enquiry_followup_next_call_date AS next_call
             ${base} ORDER BY ${dt} DESC LIMIT ? OFFSET ?`,
          [...p, per, (page - 1) * per],
        ),
        q<{ n: number }>(`SELECT COUNT(*) AS n ${base}`, p),
        // cards: this month, the branch filter only
        q<{ enquiries: number; leads: number; admissions: number }>(
          `SELECT
             (SELECT COUNT(*) FROM student_master_dashboard s WHERE s.is_delete ${ND} AND COALESCE(s.enquiry_status_name,'') <> 'Converted'
                AND ${inBr('s.enquiry_franchise_master_id')} AND DATE(${dt}) >= ?) AS enquiries,
             (SELECT COUNT(*) FROM student_master_dashboard s WHERE s.is_delete ${ND} AND ${inBr('s.enquiry_franchise_master_id')}
                AND DATE(${dt}) >= ?) AS all_enquiries,
             (SELECT COUNT(DISTINCT e.student_master_id) FROM enroll_master_dashboard e WHERE e.is_delete ${ND}
                AND ${inBr('e.franchise_master_id')} AND DATE(${IST('e.created_date')}) >= ?) AS admissions`,
          [...ids, monthStart, ...ids, monthStart, ...ids, monthStart],
        ),
      ])
      return json({ rows, total: Number(tot[0]?.n ?? 0), month: month[0] ?? null })
    }

    if (body.action === 'students') {
      // the ERP's Student list: one row per converted student (as the ERP counts them); deleted ones never
      const dt = IST('s.date_of_joining')
      const w: string[] = [`s.is_delete ${ND}`, `s.enquiry_status_name = 'Converted'`, branch ? 'FIND_IN_SET(?, s.franchise_master_ids)' : '1=1']
      const p: unknown[] = [...ids]
      if (from) (w.push(`DATE(${dt}) >= ?`), p.push(from))
      if (to) (w.push(`DATE(${dt}) <= ?`), p.push(to))
      if (text) (w.push('(s.student_name LIKE ? OR s.phone LIKE ? OR s.whatsapp LIKE ? OR s.alternate_no LIKE ?)'), p.push(`%${text}%`, `%${text}%`, `%${text}%`, `%${text}%`))
      if (body.course) (w.push('FIND_IN_SET(?, s.course_master_ids)'), p.push(String(Number(body.course))))
      if (body.status === 'due') w.push('s.balance >= 1')
      if (body.status === 'paid') w.push('COALESCE(s.balance, 0) < 1')
      const base = `FROM student_master_dashboard s WHERE ${w.join(' AND ')}`
      const [rows, tot, sums, month] = await Promise.all([
        q(
          `SELECT s.student_master_id AS id, s.student_name AS name, s.phone, s.whatsapp, s.alternate_no, s.email,
                  ${dt} AS joined_at, s.course_full_names AS course, s.course_names AS course_short, s.franchise_names AS branch,
                  s.total_payable, s.total_paid, s.balance, ${IST('s.last_receipt_paid_on')} AS last_paid_at, s.last_receipt_paid_amount AS last_paid_amount,
                  ${IST('s.last_present_on')} AS last_present_at
             ${base} ORDER BY s.date_of_joining IS NULL, ${dt} DESC, s.student_master_id DESC LIMIT ? OFFSET ?`,
          [...p, per, (page - 1) * per],
        ),
        q<{ n: number }>(`SELECT COUNT(*) AS n ${base}`, p),
        q<{ payable: number; paid: number; balance: number }>(`SELECT COALESCE(SUM(s.total_payable),0) AS payable, COALESCE(SUM(s.total_paid),0) AS paid, COALESCE(SUM(GREATEST(s.balance,0)),0) AS balance ${base}`, p),
        q<{ admissions: number }>(
          `SELECT COUNT(DISTINCT e.student_master_id) AS admissions FROM enroll_master_dashboard e WHERE e.is_delete ${ND}
              AND ${inBr('e.franchise_master_id')} AND DATE(${IST('e.created_date')}) >= ?`,
          [...ids, monthStart],
        ),
      ])
      return json({ rows, total: Number(tot[0]?.n ?? 0), sums: sums[0] ?? null, month: month[0] ?? null })
    }
    return fail('Unknown action')
  } catch (e) {
    const m = (e as Error).message ?? String(e)
    return fail(/access denied/i.test(m) ? 'The ERP database refused the login (check PRIDE_ERP_DB_PASS).' : `ERP database: ${m}`, 502)
  } finally {
    await db?.end().catch(() => {})
  }
})
