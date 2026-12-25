// wa-media-push: saves one WhatsApp template's sample image / video / PDF (bytes sent in the body) into the public
// bucket wa-media and records it in wa_template_samples, so the template's card can show it.
// Used once from a signed-in HelloRix page (Meta's sample files are readable there, not from the server).
//
//   POST ?template=<name>   body = the file bytes   headers: content-type (image/jpeg | image/png | video/mp4 | application/pdf),
//        x-import-token = a live token from wa_media_import_tokens (made by hand in SQL, expires in hours)
//     → { template, url }  ·  a template that already has a sample keeps it (nothing is overwritten or deleted).
import { createClient } from 'npm:@supabase/supabase-js@2.49.4'

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'content-type, x-import-token', 'Access-Control-Allow-Methods': 'POST, OPTIONS' }
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'video/mp4': 'mp4', 'application/pdf': 'pdf' }

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ error: 'Use POST' }, 405)
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })
  const token = req.headers.get('x-import-token') ?? ''
  const { data: tok } = await admin.from('wa_media_import_tokens').select('tenant_id').eq('token', token).gt('expires_at', new Date().toISOString()).maybeSingle()
  if (!token || !tok) return json({ error: 'Not allowed' }, 401)

  const template = (new URL(req.url).searchParams.get('template') ?? '').trim()
  if (!/^[a-z0-9_]{1,512}$/.test(template)) return json({ error: 'A template name is needed' }, 400)
  const type = (req.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
  const ext = EXT[type]
  if (!ext) return json({ error: `Not an image / video / PDF (${type})` }, 400)
  const bytes = new Uint8Array(await req.arrayBuffer())
  if (!bytes.length || bytes.length > 20 * 1024 * 1024) return json({ error: 'Empty or larger than 20 MB' }, 400)

  const { data: have } = await admin.from('wa_template_samples').select('media_url').eq('tenant_id', tok.tenant_id).eq('template', template).maybeSingle()
  if (have) return json({ template, url: have.media_url, kept: true })
  const path = `${tok.tenant_id}/meta/${template}.${ext}`
  const { error: ue } = await admin.storage.from('wa-media').upload(path, bytes, { contentType: type, upsert: false })
  if (ue && !/exists/i.test(ue.message)) return json({ error: ue.message }, 500)
  const url = admin.storage.from('wa-media').getPublicUrl(path).data.publicUrl
  const { error: ie } = await admin.from('wa_template_samples').insert({ tenant_id: tok.tenant_id, template, media_url: url, source: 'meta' })
  if (ie && !/duplicate/i.test(ie.message)) return json({ error: ie.message }, 500)
  return json({ template, url })
})
