// bizdock-drive: BizDock's own Google Drive (admin → System Connections → BizDock Drive). Every client's recordings are
// copied into it (the zoom function's bz_work run): <root>/<client>/<Zoom | Callyzer Recording | AI Call Recording>/<yyyy-mm>/…
// Platform owners only.
//   { action: 'start', back }        → { url }: Google's login in a popup (BizDock's Google app, Drive access); Google comes
//                                      back to google-oauth (bizdock.in/api/google-oauth.php), which saves the login here
//   { action: 'folders', parent? }   → { folders, path }: the folders in a folder (My Drive when none), for picking the root
//   { action: 'set_root', id }       → the folder every client's folder goes in
//   { action: 'new_folder', parent?, name } → { id, name }: a new folder in that folder (My Drive when none)
// The login never reaches the browser.
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2.49.4'
import { platformSecret } from '../_shared/platform-secret.ts'
import { drive, FOLDER, platformDriveToken } from '../_shared/google.ts'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
const fail = (message: string, status = 400) => json({ error: message }, status)
// the same redirect as google-oauth (the one in the OAuth client's settings)
const redirectUri = () => Deno.env.get('GOOGLE_REDIRECT_URL') || 'https://bizdock.in/api/google-oauth.php'
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive openid email'
const newState = () => 'bz' + Array.from(crypto.getRandomValues(new Uint8Array(24)), (x) => x.toString(16).padStart(2, '0')).join('')

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return fail('Use POST', 405)
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } }) as SupabaseClient
  const asCaller = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } },
  })
  const { data: me } = await asCaller.auth.getUser()
  if (!me.user) return fail('Please log in again.', 401)
  const { data: owner } = await admin.from('platform_owners').select('user_id').eq('user_id', me.user.id).maybeSingle()
  if (!owner) return fail('Only BizDock’s owners can do this.', 403)
  const b = await req.json().catch(() => ({}))

  if (b.action === 'start') {
    const clientId = await platformSecret(admin, 'GOOGLE_OAUTH_CLIENT_ID')
    if (!clientId) return fail('BizDock’s Google app keys are missing (System Connections → Google app).')
    const back = /^(https:\/\/[a-z0-9.-]+|http:\/\/localhost)(:\d+)?(\/[\w./-]*)?$/i.test(String(b.back ?? '')) ? String(b.back) : null
    const state = newState()
    const { error } = await admin.from('platform_drive_states').insert({ id: state, user_id: me.user.id, back })
    if (error) return fail(error.message, 500)
    const url = `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri(),
      response_type: 'code',
      scope: DRIVE_SCOPE,
      access_type: 'offline',
      prompt: 'consent select_account',
      include_granted_scopes: 'true',
      state,
    })}`
    return json({ url, state })
  }

  let token: string
  try {
    token = await platformDriveToken(admin)
  } catch (e) {
    return fail((e as Error).message)
  }

  if (b.action === 'folders') {
    const parent = String(b.parent ?? 'root').replace(/[^\w-]/g, '') || 'root'
    try {
      const folders: { id: string; name: string }[] = []
      let next = ''
      do {
        const d = await drive(
          token,
          `/files?${new URLSearchParams({
            q: `'${parent}' in parents and mimeType='${FOLDER}' and trashed=false`,
            fields: 'nextPageToken, files(id,name)',
            orderBy: 'name',
            pageSize: '200',
            ...(next ? { pageToken: next } : {}),
          })}`,
        )
        folders.push(...((d.files ?? []) as { id: string; name: string }[]))
        next = String(d.nextPageToken ?? '')
      } while (next && folders.length < 1000)
      // the way back up (My Drive → … → this folder)
      const path: { id: string; name: string }[] = []
      let at = parent
      for (let i = 0; i < 10 && at !== 'root'; i++) {
        const f = await drive(token, `/files/${at}?fields=id,name,parents`)
        if (!f.parents?.length) break
        path.unshift({ id: f.id, name: f.name })
        at = f.parents[0]
      }
      return json({ folders, path })
    } catch (e) {
      return fail((e as Error).message)
    }
  }

  if (b.action === 'new_folder') {
    const parent = String(b.parent ?? 'root').replace(/[^\w-]/g, '') || 'root'
    const name = String(b.name ?? '').replace(/[\\/]+/g, '-').trim().slice(0, 120)
    if (!name) return fail('Type the folder’s name.')
    try {
      const f = await drive(token, '/files?fields=id,name', { method: 'POST', body: JSON.stringify({ name, mimeType: FOLDER, parents: [parent] }) })
      return json({ id: f.id, name: f.name })
    } catch (e) {
      return fail((e as Error).message)
    }
  }

  if (b.action === 'set_root') {
    const id = String(b.id ?? '').replace(/[^\w-]/g, '')
    if (!id) return fail('Pick a folder.')
    try {
      const f = await drive(token, `/files/${id}?fields=id,name,mimeType,trashed,capabilities(canAddChildren)`)
      if (f.mimeType !== FOLDER || f.trashed) return fail('That isn’t a folder.')
      if (f.capabilities && f.capabilities.canAddChildren === false) return fail('BizDock can’t add files in that folder.')
      const { error } = await admin.from('platform_drive').update({ root_folder_id: f.id, root_folder_name: f.name, updated_at: new Date().toISOString() }).eq('id', 1)
      if (error) return fail(error.message, 500)
      return json({ ok: true, name: f.name })
    } catch (e) {
      return fail((e as Error).message)
    }
  }
  return fail('Unknown action')
})
