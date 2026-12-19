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

type Body = { tenant_id?: string; action?: string; from?: string; to?: string; branch?: string; status?: string; q?: string; page?: number; per?: number }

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
      const statuses = await q<{ name: string }>(
        `SELECT DISTINCT enquiry_status_name AS name FROM student_master_dashboard WHERE is_delete ${ND} AND enquiry_status_name IS NOT NULL AND enquiry_status_name <> '' ORDER BY name`,
      )
      return json({ branches: brs, statuses: statuses.map((s) => s.name) })
    }

    const per = Math.min(Math.max(Number(body.per) || 50, 10), 200)
    const page = Math.max(Number(body.page) || 1, 1)
    const from = day(body.from)
    const to = day(body.to)
    const branch = body.branch && brIds.includes(Number(body.branch)) ? Number(body.branch) : null
    const text = String(body.q ?? '').trim().slice(0, 60)

    if (body.action === 'enquiries') {
      const dt = IST('COALESCE(s.enquired_on, s.created_date)')
      const w: string[] = [`s.is_delete ${ND}`]
      const p: unknown[] = []
      w.push(`s.enquiry_franchise_master_id IN (${(branch ? [branch] : brIds).map(() => '?').join(',')})`)
      p.push(...(branch ? [branch] : brIds))
      if (from) (w.push(`DATE(${dt}) >= ?`), p.push(from))
      if (to) (w.push(`DATE(${dt}) <= ?`), p.push(to))
      if (text) (w.push('(s.student_name LIKE ? OR s.phone LIKE ? OR s.whatsapp LIKE ?)'), p.push(`%${text}%`, `%${text}%`, `%${text}%`))
      const base = `FROM student_master_dashboard s WHERE ${w.join(' AND ')}`
      const sw = body.status ? ' AND s.enquiry_status_name = ?' : ''
      const sp = body.status ? [body.status] : []
      const [rows, tot, counts] = await Promise.all([
        q(
          `SELECT s.student_master_id AS id, s.student_name AS name, s.phone, s.whatsapp, s.email,
                  ${dt} AS enquired_at, s.enquiry_course_full_names AS course, s.enquiry_course_names AS course_short,
                  s.enquiry_source AS source, s.enquiry_lead, s.enquiry_type, s.enquiry_status_name AS status,
                  s.enquiry_taken_by_name AS taken_by, s.enquiry_franchise_name AS branch, s.enquiry_net_amount AS amount,
                  ${IST('s.last_enquiry_followup_called_date')} AS last_followup_at, s.last_enquiry_followup_comment AS last_comment,
                  s.last_enquiry_followup_called_by_name AS last_followup_by, s.last_enquiry_followup_next_call_date AS next_call
             ${base}${sw} ORDER BY ${dt} DESC LIMIT ? OFFSET ?`,
          [...p, ...sp, per, (page - 1) * per],
        ),
        q<{ n: number }>(`SELECT COUNT(*) AS n ${base}${sw}`, [...p, ...sp]),
        q<{ status: string; n: number }>(`SELECT COALESCE(s.enquiry_status_name,'') AS status, COUNT(*) AS n ${base} GROUP BY s.enquiry_status_name ORDER BY n DESC`, p),
      ])
      return json({ rows, total: Number(tot[0]?.n ?? 0), counts })
    }

    if (body.action === 'students') {
      // one row per admission (enroll), with the student's fees from the dashboard table
      const dt = IST('COALESCE(e.enrolled_on, e.created_date)')
      const w: string[] = [`e.is_delete ${ND}`]
      const p: unknown[] = []
      w.push(`e.franchise_master_id IN (${(branch ? [branch] : brIds).map(() => '?').join(',')})`)
      p.push(...(branch ? [branch] : brIds))
      if (from) (w.push(`DATE(${dt}) >= ?`), p.push(from))
      if (to) (w.push(`DATE(${dt}) <= ?`), p.push(to))
      if (text) (w.push('(e.student_name LIKE ? OR e.phone LIKE ? OR e.admission_no LIKE ?)'), p.push(`%${text}%`, `%${text}%`, `%${text}%`))
      if (body.status === 'due') w.push('s.balance >= 1')
      if (body.status === 'paid') w.push('COALESCE(s.balance, 0) < 1')
      const base = `FROM enroll_master_dashboard e LEFT JOIN student_master_dashboard s ON s.student_master_id = e.student_master_id WHERE ${w.join(' AND ')}`
      const [rows, tot, sums] = await Promise.all([
        q(
          `SELECT e.enroll_master_id AS id, e.student_master_id AS student_id, e.admission_no, e.student_name AS name, e.phone,
                  s.whatsapp, s.email, ${dt} AS admitted_at, e.course_full_names AS course, e.course_names AS course_short,
                  e.franchise_name AS branch, e.price, e.created_by_name AS admitted_by,
                  s.total_payable, s.total_paid, s.balance, ${IST('s.last_receipt_paid_on')} AS last_paid_at, s.last_receipt_paid_amount AS last_paid_amount,
                  ${IST('s.last_present_on')} AS last_present_at, s.enquiry_source AS source
             ${base} ORDER BY ${dt} DESC LIMIT ? OFFSET ?`,
          [...p, per, (page - 1) * per],
        ),
        q<{ n: number }>(`SELECT COUNT(*) AS n ${base}`, p),
        q<{ price: number; students: number }>(`SELECT COALESCE(SUM(e.price),0) AS price, COUNT(DISTINCT e.student_master_id) AS students ${base}`, p),
      ])
      return json({ rows, total: Number(tot[0]?.n ?? 0), sums: sums[0] ?? null })
    }
    return fail('Unknown action')
  } catch (e) {
    const m = (e as Error).message ?? String(e)
    return fail(/access denied/i.test(m) ? 'The ERP database refused the login (check PRIDE_ERP_DB_PASS).' : `ERP database: ${m}`, 502)
  } finally {
    await db?.end().catch(() => {})
  }
})
