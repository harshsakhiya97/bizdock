// zoom-webhook: public — Zoom's event notifications (Event Subscriptions of a Zoom app).
//
//   POST https://<project>.supabase.co/functions/v1/zoom-webhook      (deploy with --no-verify-jwt)
//   BizDock's own Zoom app calls https://bizdock.in/api/zoom-webhook.php, which forwards here unchanged (site-api/).
//
// "meeting.created / updated / deleted": a meeting made straight in Zoom goes into the host's calendar (zoom function).
//
// "app_deauthorized" (the app removed from a Zoom account): that account's Zoom logins are deleted and it shows Reconnect.
//
// Zoom sends every recording of the whole Zoom account here; only the meeting IDs on a Zoom account's
// "Auto-import recordings" list (public.zoom_watched_meetings) are used: "recording.completed" → one Done team
// meeting in that member's account + its recording, which the zoom function's recording job then copies,
// transcribes and summarises. Everything else is answered 200 and ignored.
//
// Secret ZOOM_WEBHOOK_SECRET = the app's Secret Token (Zoom app → Features → Secret Token), pasted in the admin
// (System Connections → Zoom app) or set as an edge function secret. It checks Zoom's
// signature on every call and answers Zoom's endpoint validation.
//
// Also (from the database, x-cron-secret): { action: 'title', recording_id } — once an imported recording's AI summary
// is written, its meeting is renamed "<who it was with> - <purpose>" (Gemini, from the summary and transcript).
import { createClient } from 'npm:@supabase/supabase-js@2.49.4'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const enc = new TextEncoder()
async function hmacHex(secret: string, text: string) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(text))
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** compare without leaking where they differ */
const same = (a: string, b: string) => {
  if (a.length !== b.length) return false
  let d = 0
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return d === 0
}

const admin = () => createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })

const TITLE_PROMPT = `You name a recorded meeting for a CRM calendar. Read its summary and transcript and write ONE line:
"<Name> - <purpose>"
- <Name>: who the host met with — the other speaker(s) in the transcript, by first name or full name as they appear, never the host and never a word like "Team" or "Client". Two people: "A & B"; more: "A & 2 others". Only the host speaks: leave the name out and write just the purpose.
- <purpose>: what the meeting was about, in a few plain English words (e.g. "Podcast proposal call", "VSL script review", "AI automation demo").
- At most 45 characters in total. No quotes, no date, no emoji, no full stop at the end.
- If there is too little to tell (empty or a few seconds of silence), set sure to false.`

/** an imported recording's meeting → "<who> - <purpose>" */
async function nameMeeting(recordingId: string) {
  const db = admin()
  const { data: r } = await db.from('meeting_recordings').select('id, tenant_id, meeting_id, summary, transcript').eq('id', recordingId).maybeSingle()
  if (!r?.meeting_id) return { skipped: 'no recording' }
  const { data: m } = await db.from('meetings').select('id, zoom_import, assigned_to').eq('id', r.meeting_id).maybeSingle()
  if (!m?.zoom_import) return { skipped: 'not imported' }
  if (!r.summary && !r.transcript) return { skipped: 'no summary' }
  const { data: conn } = await db.from('integrations').select('id, config').eq('tenant_id', r.tenant_id).eq('provider', 'gemini').eq('is_enabled', true).order('updated_at', { ascending: false }).limit(1).maybeSingle()
  const cfg = (conn?.config ?? {}) as Record<string, string>
  const key = String(cfg.api_key ?? '').trim()
  if (!conn || !key) return { skipped: 'no Gemini' }
  const model = String(cfg.model || 'gemini-flash-latest')
  const { data: host } = await db.from('tenant_members').select('user_id').eq('id', m.assigned_to).maybeSingle()
  const { data: prof } = host?.user_id ? await db.from('profiles').select('full_name').eq('id', host.user_id).maybeSingle() : { data: null }
  // the speakers, most lines first ("[mm:ss] Name: text")
  const count = new Map<string, number>()
  for (const l of String(r.transcript ?? '').split('\n')) {
    const who = l.match(/^\[[0-9:]+\]\s*([^:]{1,60}):/)?.[1]?.trim()
    if (who) count.set(who, (count.get(who) ?? 0) + 1)
  }
  const speakers = [...count.entries()].sort((a, b) => b[1] - a[1]).map(([n]) => n)
  const text = `${TITLE_PROMPT}\n\nHost: ${prof?.full_name ?? 'the host'}\nSpeakers (most lines first): ${speakers.join(', ') || 'unknown'}\n\nSUMMARY:\n${String(r.summary ?? '').slice(0, 8000)}\n\nTRANSCRIPT (start):\n${String(r.transcript ?? '').slice(0, 20000)}`
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST',
    headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text }] }],
      generationConfig: { temperature: 0.2, maxOutputTokens: 2000, responseMimeType: 'application/json', responseSchema: { type: 'OBJECT', properties: { title: { type: 'STRING' }, sure: { type: 'BOOLEAN' } }, required: ['title', 'sure'] } },
    }),
  })
  const d = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(d?.error?.message ? `Gemini: ${d.error.message}` : `Gemini error ${res.status}`)
  const u = d?.usageMetadata ?? {}
  await db.from('ai_usage').insert({ tenant_id: r.tenant_id, integration_id: conn.id, model, feature: 'meeting_title', input_tokens: Number(u.promptTokenCount ?? 0), output_tokens: Number(u.candidatesTokenCount ?? 0) + Number(u.thoughtsTokenCount ?? 0), member_id: null })
  const out = ((d?.candidates?.[0]?.content?.parts ?? []) as { text?: string; thought?: boolean }[]).filter((p) => !p.thought).map((p) => p.text ?? '').join('')
  let got: { title?: string; sure?: boolean } = {}
  try {
    got = JSON.parse(out)
  } catch {
    return { skipped: 'no answer' }
  }
  const title = String(got.title ?? '').replace(/\s+/g, ' ').replace(/^["'“]+|["'”.]+$/g, '').trim().slice(0, 60)
  if (!got.sure || title.length < 3) return { skipped: 'unclear', title }
  await db.from('meetings').update({ title }).eq('id', m.id)
  return { ok: true, title }
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ ok: true })

  // from the database: name an imported recording's meeting
  const cron = req.headers.get('x-cron-secret')
  if (cron) {
    const { data: want } = await admin().rpc('workflow_cron_secret')
    if (!want || !same(cron, String(want))) return json({ error: 'Not allowed' }, 401)
    const b = await req.json().catch(() => ({}))
    if (b.action !== 'title' || !b.recording_id) return json({ error: 'Unknown action' }, 400)
    try {
      return json(await nameMeeting(String(b.recording_id)))
    } catch (e) {
      return json({ error: (e as Error).message }, 500)
    }
  }

  // Which app's Secret Token signs this call: BizDock's own Zoom app comes through bizdock.in/api/zoom-webhook.php
  // (?via=bizdock, its token pasted in the admin); a client's own Server-to-Server app calls here directly and is signed
  // with that app's token (the ZOOM_WEBHOOK_SECRET edge function secret, or ?account=<connection> with its webhook_secret).
  const url = new URL(req.url)
  const db0 = admin()
  const { data: saved } = await db0.from('platform_secrets').select('value').eq('key', 'ZOOM_WEBHOOK_SECRET').maybeSingle()
  const appSecret = String((saved as { value?: string } | null)?.value ?? '').trim()
  const envSecret = (Deno.env.get('ZOOM_WEBHOOK_SECRET') ?? '').trim()
  const viaAccount = url.searchParams.get('account')
  let secrets: string[]
  if (viaAccount) {
    const { data: acc } = await db0.from('integrations').select('config').eq('id', viaAccount).eq('provider', 'zoom').maybeSingle()
    secrets = [String((acc?.config as Record<string, string> | null)?.webhook_secret ?? '').trim()]
  } else if (url.searchParams.get('via') === 'bizdock') {
    secrets = [appSecret || envSecret]
  } else {
    // direct: a client's own app (the edge function secret first, for the URL check), else any token we know
    const { data: accs } = await db0.from('integrations').select('config').eq('provider', 'zoom').not('config->>webhook_secret', 'is', null)
    secrets = [envSecret, appSecret, ...((accs ?? []) as { config: Record<string, string> | null }[]).map((a) => String(a.config?.webhook_secret ?? '').trim())]
  }
  secrets = [...new Set(secrets.filter(Boolean))]
  const secret = secrets[0] ?? ''
  if (!secret) return json({ error: 'The webhook secret is not set up yet' }, 503)

  const raw = await req.text()
  let body: { event?: string; payload?: Record<string, unknown>; event_ts?: number }
  try {
    body = JSON.parse(raw)
  } catch {
    return json({ error: 'Bad request' }, 400)
  }

  // Zoom checking the URL (when it is saved, and every few days)
  if (body.event === 'endpoint.url_validation') {
    const plainToken = String(body.payload?.plainToken ?? '')
    if (!plainToken) return json({ error: 'Bad request' }, 400)
    return json({ plainToken, encryptedToken: await hmacHex(secret, plainToken) })
  }

  // every other call: Zoom's signature, at most 5 minutes old
  const ts = req.headers.get('x-zm-request-timestamp') ?? ''
  const sig = req.headers.get('x-zm-signature') ?? ''
  if (!ts || !sig || Math.abs(Date.now() / 1000 - Number(ts)) > 300) return json({ error: 'Not allowed' }, 401)
  let signed = false
  for (const sct of secrets) if (same(sig, `v0=${await hmacHex(sct, `v0:${ts}:${raw}`)}`)) signed = true
  if (!signed) return json({ error: 'Not allowed' }, 401)

  // the app was removed from a Zoom account (Zoom → App Marketplace → Manage → Remove): its logins are deleted and
  // the BizDock Zoom account shows "Reconnect". Meetings already imported stay with the client.
  if (body.event === 'app_deauthorized') {
    const p = (body.payload ?? {}) as Record<string, unknown>
    const userId = String(p.user_id ?? '')
    const accountId = String(p.account_id ?? '')
    if (!userId && !accountId) return json({ ok: true, ignored: 'no user' })
    const db = admin()
    let q = db.from('integrations').select('id').eq('provider', 'zoom').eq('config->>auth', 'oauth')
    q = userId ? q.eq('config->>zoom_user_id', userId) : q.eq('config->>zoom_account_id', accountId)
    const { data: rows, error } = await q
    if (error) return json({ error: error.message }, 500)
    const ids = (rows ?? []).map((r) => r.id as string)
    if (ids.length) {
      await db.from('zoom_oauth_tokens').delete().in('integration_id', ids)
      await db
        .from('integrations')
        .update({ status: 'error', last_error: 'BizDock was removed from this Zoom account. Press Reconnect in System Connections to connect it again.' })
        .in('id', ids)
    }
    return json({ ok: true, deauthorized: ids.length })
  }

  // a meeting made / changed / deleted straight in Zoom: into the calendar (the zoom function asks Zoom for the whole
  // meeting: its host and every date of a recurring one)
  if (body.event === 'meeting.created' || body.event === 'meeting.updated' || body.event === 'meeting.deleted') {
    const p0 = (body.payload ?? {}) as Record<string, unknown>
    const { data: cronSecret } = await admin().rpc('workflow_cron_secret')
    const res = await fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/zoom`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-cron-secret': String(cronSecret ?? '') },
      body: JSON.stringify({ action: 'meeting_event', event: body.event, account_id: p0.account_id, object: p0.object ?? {} }),
    })
    const out = await res.json().catch(() => ({}))
    return json({ ok: true, ...out })
  }

  if (body.event !== 'recording.completed') return json({ ok: true, ignored: body.event ?? null })
  const p = body.payload ?? {}
  const account = String(p.account_id ?? '')
  const rec = (p.object ?? {}) as Record<string, unknown>
  if (!account || !rec.id || !rec.uuid) return json({ ok: true, ignored: 'no meeting' })

  const { data, error } = await admin().rpc('zoom_import_recording', { p_account: account, p_rec: { ...rec, id: String(rec.id) } })
  if (error) {
    console.log('zoom-webhook import', error.message)
    // 500: Zoom sends it again later
    return json({ error: error.message }, 500)
  }
  return json({ ok: true, ...(data as object) })
})
