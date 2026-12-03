// zoom-webhook: public — Zoom's event notifications (Event Subscriptions of a Zoom app).
//
//   POST https://<project>.supabase.co/functions/v1/zoom-webhook      (deploy with --no-verify-jwt)
//
// Zoom sends every recording of the whole Zoom account here; only the meeting IDs on a Zoom account's
// "Auto-import recordings" list (public.zoom_watched_meetings) are used: "recording.completed" → one Done team
// meeting in that member's account + its recording, which the zoom function's recording job then copies,
// transcribes and summarises. Everything else is answered 200 and ignored.
//
// Secret ZOOM_WEBHOOK_SECRET = the app's Secret Token (Zoom app → Features → Secret Token). It checks Zoom's
// signature on every call and answers Zoom's endpoint validation.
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

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ ok: true })
  const secret = (Deno.env.get('ZOOM_WEBHOOK_SECRET') ?? '').trim()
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
  if (!same(sig, `v0=${await hmacHex(secret, `v0:${ts}:${raw}`)}`)) return json({ error: 'Not allowed' }, 401)

  if (body.event !== 'recording.completed') return json({ ok: true, ignored: body.event ?? null })
  const p = body.payload ?? {}
  const account = String(p.account_id ?? '')
  const rec = (p.object ?? {}) as Record<string, unknown>
  if (!account || !rec.id || !rec.uuid) return json({ ok: true, ignored: 'no meeting' })

  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })
  const { data, error } = await admin.rpc('zoom_import_recording', { p_account: account, p_rec: { ...rec, id: String(rec.id) } })
  if (error) {
    console.log('zoom-webhook import', error.message)
    // 500: Zoom sends it again later
    return json({ error: error.message }, 500)
  }
  return json({ ok: true, ...(data as object) })
})
