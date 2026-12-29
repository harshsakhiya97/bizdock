// pride-ai: Overview → Pride AI. A chat about the workspace's own data.
//
//   POST { tenant_id, chat_id?, message } → { chat_id, title, reply: { role, text, tables, at } } | { error }
//
// Claude (System Connections → Claude) gets the question and the ai_data views (schema), and asks for SELECTs with
// the run_sql tool. Each SELECT runs through public.ai_data_query with the caller's own token: read only, and the
// tables' row rules decide what this person can see. Tables Claude marks "show" go back to the page.
// The chat is saved in ai_chats (the caller's own chats only).
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2.49.4'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
const fail = (message: string, status = 400) => json({ error: message }, status)

type Table = { title: string; sql: string; columns: string[]; rows: Record<string, unknown>[]; truncated: boolean }
type Msg = { role: 'user' | 'assistant'; text: string; tables?: Table[]; at: string; error?: boolean }
type Block = { type: string; text?: string; id?: string; name?: string; input?: Record<string, unknown> }

const MAX_ROWS = 500
const MAX_STEPS = 8
const DEFAULT_MODEL = 'claude-sonnet-4-5'

function istNow() {
  const d = new Date(Date.now() + 330 * 60_000)
  return { day: d.toISOString().slice(0, 10), time: d.toISOString().slice(11, 16), weekday: d.toLocaleDateString('en-IN', { weekday: 'long', timeZone: 'UTC' }) }
}

function systemPrompt(workspace: string, schema: Record<string, string>, who: string) {
  const now = istNow()
  const views = Object.entries(schema)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([v, cols]) => `- ${v}(${cols})`)
    .join('\n')
  return `You are Pride AI, the data assistant inside the BizDock CRM of "${workspace}". ${who} is asking.
Today is ${now.weekday}, ${now.day}, ${now.time} India time (IST). "Aaj / today" = ${now.day}; "kal / yesterday" = the day before.

You answer questions about this workspace's own data by running PostgreSQL SELECT queries with the run_sql tool.
Rules for queries:
- Use ONLY these views (no schema prefix). Columns and types:
${views}
- One SELECT (or WITH … SELECT) per call, no semicolon. Read only. At most ${MAX_ROWS} rows come back.
- Dates: columns ending in _day are already India-time dates (created_day, completed_day, due_day, call_day, sent_day, booked_day, changed_day, activity_day). Use them for "today", "yesterday", "this month". For other timestamps use (col at time zone 'Asia/Kolkata').
- Lead category (leads.category): new, hot, warm, cold, not_interested, closed, c_not_qualified (and a few custom ones). Show them as New, Hot, Warm, Cold, Not interested, Closed, Not qualified.
- A lead's ad source (leads.ad_source): FB, Google or Other.
- Follow-ups: done = completed_at is not null. "Talked to" = talked is true (not Not answered / Switched off / Busy / Wrong number).
- Closing = lead category closed OR a payment received (invoices.paid_amount > 0 or bookings.paid_amount > 0).
- Studio Rental leads book the studio (bookings); they have no meetings.
- Calls (Callyzer): connected = duration_sec > 0; call_day is the India-time day.
- Funnel names are like "VSL - FSD", "Studio Rental": match with ilike '%vsl%' when the user says VSL.
- Names: use ilike for people and funnels. Money is in ₹.
- When the answer is a list of people / leads, include lead_id, name and phone columns (lead_id lets the user send them a WhatsApp or start a workflow).
- If a query fails, read the error, fix the query and try again. Never guess numbers: every number you state must come from a query result.

How to answer:
- Set show=true on run_sql for a result the user should see as a table (a list, a breakdown by funnel / member / day). For a single number, show=false and say it in words. Give every shown table a short title.
- Reply in the user's language and script: Hinglish (Roman Hindi) when they write Hindi or Hinglish, else English. Short and clear: the answer first, then one line on what was counted. Bold the key numbers. Don't repeat a shown table's rows in text.
- Don't mention SQL, views or tools in the answer.
- You can only read data. If asked to send a message or change something, say they can use the buttons under the table (Send WhatsApp, Create workflow, CSV) for a list of leads.`
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return fail('Use POST', 405)
  const asCaller = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } },
    auth: { persistSession: false },
  })
  const { data: me } = await asCaller.auth.getUser()
  if (!me.user) return fail('Please log in again.', 401)
  const body = (await req.json().catch(() => ({}))) as { tenant_id?: string; chat_id?: string; message?: string }
  const tenantId = String(body.tenant_id ?? '')
  const text = String(body.message ?? '').trim().slice(0, 4000)
  if (!tenantId || !text) return fail('Missing workspace or message')

  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })
  const { data: member } = await admin.from('tenant_members').select('id, user_id').eq('tenant_id', tenantId).eq('user_id', me.user.id).is('removed_at', null).maybeSingle()
  if (!member) return fail('You are not a member of this workspace.', 403)
  // permission (Access Control → Pride AI) — the same check every query makes
  const gate = await asCaller.rpc('ai_data_query', { p_tenant: tenantId, p_sql: 'select 1 ok' })
  if (gate.error) return fail(/role/i.test(gate.error.message) ? 'Your role can’t use Pride AI. Ask your admin (Access Control → Pride AI).' : gate.error.message, 403)

  const [{ data: tenant }, { data: prof }, { data: schema }, { data: conns }] = await Promise.all([
    admin.from('tenants').select('name').eq('id', tenantId).maybeSingle(),
    admin.from('profiles').select('full_name, email').eq('id', me.user.id).maybeSingle(),
    admin.rpc('ai_data_schema'),
    admin.from('integrations').select('id, label, config').eq('tenant_id', tenantId).eq('provider', 'claude').eq('is_enabled', true).order('updated_at', { ascending: false }),
  ])
  // every Claude key (System Connections → Claude API → Add account): one runs out of credit → the next one is used
  const keys = ((conns ?? []) as { id: string; label: string | null; config: Record<string, string> }[]).filter((c) => String(c.config?.api_key ?? '').trim())
  if (!keys.length) return fail('Claude is not connected (System Connections → Claude API).')
  let ki = 0
  const conn = () => keys[ki]
  const keyOf = () => String(conn().config.api_key).trim()
  const modelOf = () => String(conn().config.chat_model || DEFAULT_MODEL)
  const skipped: string[] = []

  // the chat so far
  let chatId = String(body.chat_id ?? '') || null
  let history: Msg[] = []
  let title = text.replace(/\s+/g, ' ').slice(0, 60)
  if (chatId) {
    const { data: chat } = await asCaller.from('ai_chats').select('id, title, messages').eq('id', chatId).maybeSingle()
    if (!chat) chatId = null
    else {
      history = (chat.messages as Msg[]) ?? []
      title = chat.title
    }
  }
  const userMsg: Msg = { role: 'user', text, at: new Date().toISOString() }

  const who = String(prof?.full_name || prof?.email || 'A team member')
  const system = systemPrompt(String(tenant?.name ?? 'this business'), (schema ?? {}) as Record<string, string>, who)
  const convo: { role: 'user' | 'assistant'; content: unknown }[] = []
  for (const m of history.filter((m) => !m.error).slice(-12)) {
    const note = m.tables?.length ? `\n[Shown tables: ${m.tables.map((t) => `${t.title} (${t.rows.length} rows)`).join('; ')}]` : ''
    convo.push({ role: m.role, content: (m.text || '…') + note })
  }
  // Claude wants turns to alternate, starting with the user
  while (convo.length && convo[0].role !== 'user') convo.shift()
  const merged: typeof convo = []
  for (const m of convo) {
    const last = merged[merged.length - 1]
    if (last && last.role === m.role) last.content = `${last.content}\n\n${m.content}`
    else merged.push({ ...m })
  }
  if (merged.length && merged[merged.length - 1].role === 'user') merged.pop()
  merged.push({ role: 'user', content: text })

  const tools = [
    {
      name: 'run_sql',
      description: 'Run one read-only PostgreSQL SELECT on the workspace data views. Returns the rows as JSON (at most 500).',
      input_schema: {
        type: 'object',
        properties: {
          sql: { type: 'string', description: 'One SELECT (or WITH … SELECT) on the views, no semicolon' },
          show: { type: 'boolean', description: 'true: show this result to the user as a table' },
          title: { type: 'string', description: 'Short title for the shown table' },
        },
        required: ['sql', 'show'],
      },
    },
  ]

  const tables: Table[] = []
  let answer = ''
  let inTok = 0
  let outTok = 0
  try {
    for (let step = 0; step < MAX_STEPS; step++) {
      const last = step === MAX_STEPS - 1
      const r = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'x-api-key': keyOf(), 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
        signal: AbortSignal.timeout(90_000),
        body: JSON.stringify({ model: modelOf(), max_tokens: 2500, system, messages: merged, ...(last ? {} : { tools }) }),
      })
      const d = await r.json().catch(() => ({}))
      if (!r.ok) {
        const m = String(d?.error?.message ?? `Claude error ${r.status}`)
        const noCredit = /credit|balance|billing/i.test(m)
        // this key can't answer (no credit, refused, busy): the next key, same step
        if ((noCredit || r.status === 401 || r.status === 403 || r.status === 429 || r.status === 529) && ki < keys.length - 1) {
          skipped.push(`${conn().label || 'key ' + (ki + 1)}: ${noCredit ? 'no credit' : r.status}`)
          ki++
          step--
          continue
        }
        const many = keys.length > 1 ? ` All ${keys.length} Claude keys were tried${skipped.length ? ` (${skipped.join(', ')})` : ''}.` : ''
        throw new Error(noCredit ? `Claude: no credit left.${many} Add credit in the Anthropic console (Settings → Billing).` : `Claude: ${m}${many}`)
      }
      inTok += Number(d?.usage?.input_tokens ?? 0)
      outTok += Number(d?.usage?.output_tokens ?? 0)
      const content = (d?.content ?? []) as Block[]
      const uses = content.filter((b) => b.type === 'tool_use')
      const said = content.filter((b) => b.type === 'text').map((b) => b.text ?? '').join('').trim()
      if (!uses.length) {
        answer = said
        break
      }
      merged.push({ role: 'assistant', content })
      const results = []
      for (const u of uses) {
        const sql = String(u.input?.sql ?? '')
        const res = await asCaller.rpc('ai_data_query', { p_tenant: tenantId, p_sql: sql })
        if (res.error) {
          results.push({ type: 'tool_result', tool_use_id: u.id, is_error: true, content: res.error.message })
          continue
        }
        const all = ((res.data ?? []) as Record<string, unknown>[]) ?? []
        const truncated = all.length > MAX_ROWS
        const rows = all.slice(0, MAX_ROWS)
        if (u.input?.show && rows.length) {
          tables.push({ title: String(u.input?.title ?? 'Result').slice(0, 80), sql, columns: Object.keys(rows[0]), rows, truncated })
        }
        const sample = rows.slice(0, 60)
        results.push({
          type: 'tool_result',
          tool_use_id: u.id,
          content: JSON.stringify({ row_count: rows.length, truncated, rows: sample, ...(rows.length > sample.length ? { note: `only the first ${sample.length} rows are listed here` } : {}) }),
        })
      }
      merged.push({ role: 'user', content: results })
    }
  } catch (e) {
    const reply: Msg = { role: 'assistant', text: (e as Error).message, at: new Date().toISOString(), error: true }
    const saved = await save(asCaller, tenantId, member.id, chatId, title, [...history, userMsg, reply])
    return json({ chat_id: saved, title, reply })
  }
  if (!answer) answer = tables.length ? 'Here it is.' : 'I couldn’t find an answer to that.'
  const reply: Msg = { role: 'assistant', text: answer, tables, at: new Date().toISOString() }
  const saved = await save(asCaller, tenantId, member.id, chatId, title, [...history, userMsg, reply])
  // counted in ai_usage (System Connections cards, the monthly AI limit)
  await admin.from('ai_usage').insert({ tenant_id: tenantId, integration_id: conn().id, model: modelOf(), feature: 'pride_ai', input_tokens: inTok, output_tokens: outTok, member_id: member.id })
  return json({ chat_id: saved, title, reply })
})

async function save(sb: SupabaseClient, tenantId: string, memberId: string, chatId: string | null, title: string, messages: Msg[]) {
  if (chatId) {
    await sb.from('ai_chats').update({ messages, updated_at: new Date().toISOString() }).eq('id', chatId)
    return chatId
  }
  const { data } = await sb.from('ai_chats').insert({ tenant_id: tenantId, member_id: memberId, title, messages }).select('id').single()
  return (data?.id as string | undefined) ?? null
}
