// tagmango: a workspace's TagMango (System Connections → TagMango: the Platform Integrations API key).
//
// TagMango's Platform Integrations key can't read lists (students, courses, orders): TagMango sends each event to
// BizDock as it happens (webhooks). Every event is kept in tagmango_events (System Connections → TagMango → Logs).
//
//   POST /tagmango/h/<hook key>/<event>        from TagMango (no login: the hook key is the secret)
//        order completed / renewal  → the person becomes a Student: a purchase of the course (+ its payment)
//        sign-up, free mango, lead capture, order started / failed → an Enquiry (if they aren't one already)
//        course progress / completed, webinar attended, refund, subscription expired → a note on the person
//        each course name seen becomes a course in Masters (source TagMango)
//   POST { action: 'register', id }            from the app (System Connections): ask TagMango to send the events here
//   POST { action: 'register', id } + x-cron-secret   the same, from the server
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2.49.4'

const BASE = 'https://api-prod-new.tagmango.com'
const FN_URL = `${Deno.env.get('SUPABASE_URL')}/functions/v1/tagmango`
/** the events BizDock listens to */
export const EVENTS = [
  'order.created.all',
  'order.recurring.created',
  'order.refund.initiated',
  'user.signup',
  'account.free-mango-subscribed',
  'lead.capture',
  'course.progress',
  'course.completed.all',
  'webinar.attended',
  'subscription.expired',
]

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-secret',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
const fail = (message: string, status = 400) => json({ error: message }, status)

type Row = { id: string; tenant_id: string; config: Record<string, unknown>; is_enabled: boolean }
type P = Record<string, unknown>
const s = (v: unknown) => (v == null || v === '' ? null : String(v).trim() || null)
const num = (v: unknown) => (v == null || v === '' || isNaN(Number(v)) ? null : Number(v))
/** first non-empty of these fields (TagMango's payloads differ a little per event) */
const pick = (p: P, ...keys: string[]) => {
  for (const k of keys) {
    const v = k.split('.').reduce<unknown>((o, x) => (o && typeof o === 'object' ? (o as P)[x] : undefined), p)
    if (s(v)) return s(v)
  }
  return null
}
/** India: the 10-digit number; elsewhere "+<code> <number>" */
function phoneOf(p: P) {
  const digits = String(pick(p, 'phone', 'subscriberPhone', 'user.phone', 'mobile') ?? '').replace(/\D/g, '')
  if (!digits) return null
  const dial = String(pick(p, 'dialCode', 'countryCode', 'user.dialCode') ?? '+91').replace(/\D/g, '') || '91'
  if (dial === '91') return digits.length > 10 ? digits.slice(-10) : digits
  return `+${dial} ${digits}`
}
/** IST date of an ISO time */
const istDay = (iso: string | null) => new Date(new Date(iso ?? Date.now()).getTime() + 330 * 60_000).toISOString().slice(0, 10)

async function ensureLead(admin: SupabaseClient, tenant: string, p: P, buyer: boolean) {
  const phone = phoneOf(p)
  const email = pick(p, 'email', 'subscriberEmail', 'user.email')?.toLowerCase() ?? null
  const name = pick(p, 'name', 'subscriberName', 'user.name', 'fullName') ?? email?.split('@')[0] ?? 'TagMango student'
  // the same person: same last 10 digits, else same email
  let lead: { id: string } | null = null
  if (phone) {
    const last = phone.replace(/\D/g, '').slice(-10)
    const { data } = await admin.from('leads').select('id, phone').eq('tenant_id', tenant).ilike('phone', `%${last.slice(-5)}`).limit(50)
    lead = ((data ?? []) as { id: string; phone: string }[]).find((l) => l.phone.replace(/\D/g, '').endsWith(last)) ?? null
  }
  if (!lead && email) {
    const { data } = await admin.from('leads').select('id').eq('tenant_id', tenant).ilike('email', email).limit(1)
    lead = (data?.[0] as { id: string }) ?? null
  }
  if (lead) return { lead_id: lead.id, created: false }
  if (!phone) return { lead_id: null, created: false, why: 'No phone number in the event, so no enquiry was added.' }
  const { data: biz } = await admin.from('businesses').select('id').eq('tenant_id', tenant).eq('is_active', true).order('sort_order').limit(1)
  if (!biz?.length) return { lead_id: null, created: false, why: 'This workspace has no business to add the enquiry to.' }
  const { data: src } = await admin.from('lead_sources').select('id').eq('tenant_id', tenant).eq('name', 'TagMango').maybeSingle()
  const [first, ...rest] = name.split(/\s+/)
  const { data: ins, error } = await admin
    .from('leads')
    .insert({
      tenant_id: tenant,
      business_id: biz[0].id,
      first_name: first.slice(0, 80),
      last_name: rest.join(' ').slice(0, 80) || null,
      phone,
      email,
      city: pick(p, 'city'),
      source_id: src?.id ?? null,
      tags: buyer ? ['TagMango', 'Student'] : ['TagMango'],
      extra: { tagmango_id: pick(p, 'subscriberId', 'userId', 'user._id', 'user.id') },
    })
    .select('id')
    .single()
  if (error) throw new Error(`Adding the enquiry: ${error.message}`)
  await admin.from('lead_activities').insert({ tenant_id: tenant, lead_id: ins.id, kind: 'created', note: 'Added from TagMango' })
  return { lead_id: ins.id as string, created: true }
}

/** the course in Masters (source TagMango), added the first time its name is seen */
async function ensureCourse(admin: SupabaseClient, tenant: string, name: string, price: number | null) {
  const ref = name.trim().toLowerCase()
  const { data: have } = await admin.from('products').select('id').eq('tenant_id', tenant).eq('source', 'tagmango').eq('external_ref', ref).maybeSingle()
  if (have) return have.id as string
  const { data: biz } = await admin.from('businesses').select('id').eq('tenant_id', tenant).eq('is_active', true).order('sort_order').limit(1)
  if (!biz?.length) return null
  const { data, error } = await admin
    .from('products')
    .insert({ tenant_id: tenant, business_id: biz[0].id, name: name.trim().slice(0, 200), price: price ?? 0, kind: 'product', category: 'Course', is_active: true, source: 'tagmango', external_ref: ref })
    .select('id')
    .single()
  if (error) return null
  return data.id as string
}

async function note(admin: SupabaseClient, tenant: string, lead: string | null, text: string) {
  if (lead) await admin.from('lead_activities').insert({ tenant_id: tenant, lead_id: lead, kind: 'note', note: text.slice(0, 1000) })
}

async function handle(admin: SupabaseClient, row: Row, event: string, p: P) {
  const tenant = row.tenant_id
  const status = (pick(p, 'status', 'orderStatus') ?? '').toLowerCase()
  const course = pick(p, 'mangoName', 'courseName', 'course.title', 'course.name', 'webinarName', 'webinar.title', 'mango.title', 'title')
  const isOrder = event.startsWith('order.created')
  const paid = (isOrder && (status === 'completed' || event === 'order.created.completed')) || event === 'order.recurring.created'
  const log: P = {
    tenant_id: tenant,
    integration_id: row.id,
    event: isOrder && status ? `order.${status}` : event,
    subscriber_id: pick(p, 'subscriberId', 'userId'),
    name: pick(p, 'name', 'subscriberName', 'user.name'),
    email: pick(p, 'email', 'subscriberEmail', 'user.email'),
    phone: phoneOf(p),
    course,
    order_id: pick(p, 'orderId', 'order._id'),
    order_status: status || null,
    amount: num(p.amountPayable ?? p.amount),
    payload: p,
  }
  try {
    const who = await ensureLead(admin, tenant, p, paid)
    log.lead_id = who.lead_id
    if (!who.lead_id) return { ...log, status: 'skipped', result: who.why }
    const parts: string[] = [who.created ? (paid ? 'New student added' : 'New enquiry added') : 'Matched an existing person']

    if (course) await ensureCourse(admin, tenant, course, num(p.amount))

    if (paid) {
      const orderId = pick(p, 'orderId') ?? `${log.subscriber_id}:${pick(p, 'orderTime') ?? Date.now()}`
      const ref = `tagmango:${orderId}${event === 'order.recurring.created' ? `:${pick(p, 'renewalCount') ?? pick(p, 'orderTime') ?? ''}` : ''}`
      const { data: had } = await admin.from('purchases').select('id').eq('tenant_id', tenant).eq('external_ref', ref).maybeSingle()
      if (had) {
        log.purchase_id = had.id
        parts.push('purchase already saved')
      } else {
        const { data: lead } = await admin.from('leads').select('business_id').eq('id', who.lead_id).single()
        const productId = course ? await ensureCourse(admin, tenant, course, num(p.amount)) : null
        const total = num(p.amountPayable) ?? num(p.amount) ?? 0
        const day = istDay(pick(p, 'orderTime'))
        const { data: pur, error } = await admin
          .from('purchases')
          .insert({
            tenant_id: tenant,
            business_id: lead!.business_id,
            lead_id: who.lead_id,
            product_id: productId,
            name: (course ?? 'TagMango purchase').slice(0, 200),
            price: num(p.amount) ?? total,
            gst_amount: num(p.gst) ?? 0,
            total_amount: total,
            purchase_date: day,
            status: 'active',
            notes: [`TagMango order ${orderId}`, s(p.coupon) ? `coupon ${p.coupon}` : null, s(p.affiliateName) ? `affiliate ${p.affiliateName}` : null, event === 'order.recurring.created' ? 'renewal' : null].filter(Boolean).join(' · '),
            external_ref: ref,
          })
          .select('id')
          .single()
        if (error) throw new Error(`Saving the purchase: ${error.message}`)
        log.purchase_id = pur.id
        if (total > 0) await admin.from('purchase_payments').insert({ tenant_id: tenant, purchase_id: pur.id, label: 'TagMango', amount: total, paid_on: day, status: 'paid', note: `TagMango order ${orderId}` })
        // a buyer is a Student: mark the person closed
        await admin.from('leads').update({ temperature: 'closed' }).eq('id', who.lead_id).neq('temperature', 'closed')
        parts.push(`purchase of ${course ?? 'a course'} saved (₹${total})`)
      }
      await note(admin, tenant, who.lead_id, `TagMango: bought ${course ?? 'a course'}${log.amount != null ? ` · ₹${log.amount}` : ''}`)
    } else if (isOrder) {
      await note(admin, tenant, who.lead_id, `TagMango: order ${status || 'update'} for ${course ?? 'a course'}${log.amount != null ? ` · ₹${log.amount}` : ''}`)
      parts.push(status === 'failed' ? 'payment failed (stays an enquiry)' : 'checkout started (stays an enquiry)')
    } else if (event === 'order.refund.initiated') {
      await note(admin, tenant, who.lead_id, `TagMango: refund started for ${course ?? 'a course'}`)
      parts.push('refund noted')
    } else if (event.startsWith('course.')) {
      const pct = pick(p, 'progress', 'percentage', 'completion')
      await note(admin, tenant, who.lead_id, `TagMango: ${course ?? 'course'} ${event === 'course.progress' ? `progress ${pct ?? ''}%` : 'completed'}`)
      parts.push('course progress noted')
    } else if (event === 'webinar.attended') {
      await note(admin, tenant, who.lead_id, `TagMango: attended ${course ?? 'a webinar'}`)
      parts.push('attendance noted')
    } else if (event === 'subscription.expired') {
      await note(admin, tenant, who.lead_id, `TagMango: ${course ?? 'subscription'} expired`)
      parts.push('expiry noted')
    } else {
      await note(admin, tenant, who.lead_id, `TagMango: ${event.replace(/[.-]/g, ' ')}${course ? ` · ${course}` : ''}`)
    }
    return { ...log, status: 'ok', result: parts.join(' · ') }
  } catch (e) {
    return { ...log, status: 'error', result: (e as Error).message.slice(0, 500) }
  }
}

function keyOf(row: Row) {
  const key = String(row.config.api_key ?? '').trim()
  if (!key) throw new Error('The TagMango API key is missing.')
  return key
}

async function register(admin: SupabaseClient, row: Row) {
  const key = keyOf(row)
  const hook = String(row.config.hook_key ?? '') || crypto.randomUUID().replace(/-/g, '')
  const done = (row.config.webhooks ?? {}) as Record<string, string>
  const out: Record<string, string> = { ...done }
  const errors: string[] = []
  for (const ev of EVENTS) {
    if (done[ev] && !done[ev].startsWith('error')) continue
    const res = await fetch(`${BASE}/api/v1/integration/webhook/webhook`, {
      method: 'POST',
      headers: { accept: 'application/json', 'Content-Type': 'application/json', 'x-api-key': key },
      body: JSON.stringify({ hookUrl: `${FN_URL}/h/${hook}/${ev}`, event: ev }),
    })
    const body = (await res.json().catch(() => ({}))) as P
    if (res.ok) out[ev] = String((body.result as P)?.data ?? 'ok')
    else {
      // TagMango answers 500 (not 401) when it doesn't know the key
      const msg = res.status === 500 || res.status === 401 ? 'TagMango didn’t accept the API key. Copy it again from TagMango → Automation → Platform Integrations.' : `${res.status} ${String(body.message ?? '')}`.trim()
      out[ev] = `error: ${msg}`
      errors.push(`${ev}: ${msg}`)
    }
  }
  const ok = EVENTS.filter((e) => out[e] && !out[e].startsWith('error')).length
  await admin
    .from('integrations')
    .update({
      status: ok ? 'connected' : 'error',
      last_error: errors.length ? [...new Set(errors.map((x) => x.replace(/^[^:]+: /, '')))].join(' | ').slice(0, 500) : null,
      config: { ...row.config, hook_key: hook, webhooks: out, registered_at: new Date().toISOString() },
    })
    .eq('id', row.id)
  return { ok, total: EVENTS.length, errors }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return fail('Use POST', 405)
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })
  const url = new URL(req.url)

  // ---- from TagMango ----
  // /functions/v1/tagmango/h/<hook>/<event> (older: ?hook=…&event=…)
  const seg = url.pathname.split('/').filter(Boolean)
  const at = seg.indexOf('h')
  const hook = at >= 0 ? seg[at + 1] : url.searchParams.get('hook')
  const pathEvent = at >= 0 ? seg[at + 2] : null
  if (hook) {
    const { data: row } = await admin.from('integrations').select('id, tenant_id, config, is_enabled').eq('provider', 'tagmango').eq('config->>hook_key', hook).maybeSingle()
    if (!row) return json({ ok: false }, 404)
    const p = (await req.json().catch(() => ({}))) as P
    const event = pathEvent ?? url.searchParams.get('event') ?? s(p.event) ?? s(p.type) ?? 'unknown'
    if (!row.is_enabled) {
      await admin.from('tagmango_events').insert({ tenant_id: row.tenant_id, integration_id: row.id, event, status: 'skipped', result: 'TagMango is paused in System Connections', payload: p })
      return json({ ok: true })
    }
    const rec = await handle(admin, row as Row, event, p)
    await admin.from('tagmango_events').insert(rec)
    await admin.from('integrations').update({ config: { ...(row as Row).config, last_event_at: new Date().toISOString() } }).eq('id', row.id)
    // TagMango only needs a quick 200
    return json({ ok: true })
  }

  const b = (await req.json().catch(() => ({}))) as P

  // ---- setup checks (server only) ----
  const cron = req.headers.get('x-cron-secret')
  if (cron) {
    const { data: secret } = await admin.rpc('workflow_cron_secret')
    if (!secret || cron !== secret) return fail('Not allowed', 401)
    const { data: row } = await admin.from('integrations').select('id, tenant_id, config, is_enabled').eq('id', String(b.id ?? '')).eq('provider', 'tagmango').maybeSingle()
    if (!row) return fail('Not found', 404)
    if (b.action === 'register') return json(await register(admin, row as Row))
    return fail('Unknown action')
  }

  // ---- from the app ----
  const asCaller = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } },
  })
  const { data: me } = await asCaller.auth.getUser()
  if (!me.user) return fail('Please log in again.', 401)
  if (b.action === 'register') {
    // only people who manage System Connections can see this row
    const { data: ok } = await asCaller.from('integrations').select('id').eq('id', String(b.id ?? '')).eq('provider', 'tagmango').maybeSingle()
    if (!ok) return fail('TagMango isn’t connected.', 404)
    const { data: row } = await admin.from('integrations').select('id, tenant_id, config, is_enabled').eq('id', ok.id).single()
    try {
      const r = await register(admin, row as Row)
      if (!r.ok) return fail(r.errors[0]?.replace(/^[^:]+: /, '') ?? 'TagMango refused.')
      return json(r)
    } catch (e) {
      return fail((e as Error).message)
    }
  }
  return fail('Unknown action')
})
