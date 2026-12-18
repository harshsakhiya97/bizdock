// wa-media-import: copies WhatsApp template header files (video / image / document) that were uploaded to WATI
// into our own public bucket wa-media, so another WhatsApp account (HelloRix) can be sent the same file.
//
//   POST { tenant_id, account_id, files: ['Sneh_Desai_V1_720p-….mp4', …] } + header x-cron-secret
//        (public.workflow_cron_secret(); the function runs without a user login)
//     → for each file name (as WATI shows it in the template's header, "mediaFromPC"): downloads it from WATI
//       (data/videos | data/images | data/documents, by its extension), uploads it to wa-media/<tenant>/wati/<name>
//       and answers [{ name, url } | { name, error }]. A file already copied is not downloaded again.
// Reads only: the WATI account's endpoint and token. Writes only: new files in wa-media.
import { createClient } from 'npm:@supabase/supabase-js@2.49.4'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const FOLDER: Record<string, string> = { mp4: 'videos', '3gp': 'videos', '3gpp': 'videos', jpg: 'images', jpeg: 'images', png: 'images', pdf: 'documents' }
const TYPE: Record<string, string> = { mp4: 'video/mp4', '3gp': 'video/3gpp', '3gpp': 'video/3gpp', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', pdf: 'application/pdf' }

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'Use POST' }, 405)
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })
  const { data: secret } = await admin.rpc('workflow_cron_secret')
  if (!secret || req.headers.get('x-cron-secret') !== secret) return json({ error: 'Not allowed' }, 401)

  const body = (await req.json().catch(() => ({}))) as { tenant_id?: string; account_id?: string; files?: string[] }
  if (!body.tenant_id || !body.account_id || !Array.isArray(body.files) || !body.files.length) return json({ error: 'tenant_id, account_id and files are needed' }, 400)
  const { data: acc } = await admin.from('integrations').select('config').eq('id', body.account_id).eq('tenant_id', body.tenant_id).eq('provider', 'whatsapp').maybeSingle()
  const cfg = (acc?.config ?? {}) as Record<string, string>
  if (cfg.vendor !== 'wati') return json({ error: 'That account is not a WATI account of this workspace' }, 400)
  const base = (cfg.api_endpoint ?? '').trim().replace(/\/+$/, '')
  const token = (cfg.access_token ?? '').trim().replace(/^Bearer\s+/i, '')
  if (!base || !token) return json({ error: 'The WATI endpoint or token is missing' }, 400)

  const out: { name: string; url?: string; error?: string }[] = []
  for (const name of body.files.slice(0, 50)) {
    try {
      const ext = (name.split('.').pop() ?? '').toLowerCase()
      const folder = FOLDER[ext]
      if (!folder || !/^[\w.\- ()]+$/.test(name)) throw new Error('Not a video / image / PDF file name')
      const path = `${body.tenant_id}/wati/${name.replace(/[^\w.\-]+/g, '_')}`
      const url = admin.storage.from('wa-media').getPublicUrl(path).data.publicUrl
      // already copied: keep it
      const head = await fetch(url, { method: 'HEAD' })
      if (head.ok) {
        out.push({ name, url })
        continue
      }
      const res = await fetch(`${base}/api/v1/getMedia?fileName=${encodeURIComponent(`data/${folder}/${name}`)}`, { headers: { Authorization: `Bearer ${token}` } })
      if (!res.ok) throw new Error(`WATI answered ${res.status}`)
      const bytes = new Uint8Array(await res.arrayBuffer())
      if (!bytes.length) throw new Error('WATI sent an empty file')
      const { error } = await admin.storage.from('wa-media').upload(path, bytes, { contentType: TYPE[ext], upsert: false })
      if (error) throw new Error(error.message)
      out.push({ name, url })
    } catch (e) {
      out.push({ name, error: (e as Error).message })
    }
  }
  return json(out)
})
