// BizDock's Google app (Google Cloud project "BizDock", one OAuth client): a connection's access token from its Google login
// (google_oauth_tokens) and Google Drive helpers (folders, uploads) for google-drive and zoom (recordings → Drive).
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.49.4'
import { platformSecret } from './platform-secret.ts'

const cache = new Map<string, { token: string; until: number }>()
export const DRIVE = 'https://www.googleapis.com/drive/v3'
export const FOLDER = 'application/vnd.google-apps.folder'

/** a Google connection's access token (renewed with its refresh key); a refused login marks the connection to reconnect */
export async function googleToken(admin: SupabaseClient, integrationId: string): Promise<string> {
  const hit = cache.get(integrationId)
  if (hit && hit.until > Date.now() + 60_000) return hit.token
  const { data: t } = await admin.from('google_oauth_tokens').select('refresh_token').eq('integration_id', integrationId).maybeSingle()
  if (!t?.refresh_token) throw new Error('Google isn’t connected any more: press Connect in System Connections.')
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: await platformSecret(admin, 'GOOGLE_OAUTH_CLIENT_ID'),
      client_secret: await platformSecret(admin, 'GOOGLE_OAUTH_CLIENT_SECRET'),
      refresh_token: String(t.refresh_token),
      grant_type: 'refresh_token',
    }),
  })
  const d = await r.json().catch(() => ({}))
  if (!r.ok || !d.access_token) {
    const msg = `Google connection lost (${d.error_description ?? d.error ?? r.status}): press Reconnect in System Connections.`
    if (d.error === 'invalid_grant') await admin.from('integrations').update({ status: 'error', last_error: msg }).eq('id', integrationId)
    throw new Error(msg)
  }
  cache.set(integrationId, { token: String(d.access_token), until: Date.now() + (Number(d.expires_in) || 3600) * 1000 })
  return String(d.access_token)
}

/** a Drive API call → its JSON (Google's error words on failure) */
export async function drive(token: string, path: string, init: RequestInit = {}) {
  const r = await fetch(path.startsWith('http') ? path : `${DRIVE}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, ...(init.body && typeof init.body === 'string' ? { 'Content-Type': 'application/json' } : {}), ...(init.headers ?? {}) },
  })
  if (r.status === 204) return {}
  const d = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(d?.error?.message ?? `Google Drive error ${r.status}`)
  return d
}

const q = (s: string) => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")

/** the folder at this path under root (My Drive, or a picked folder; made when missing; remembered in drive_folders
 *  under key = the Drive connection) → its id */
export async function ensureFolder(admin: SupabaseClient, tenantId: string, token: string, parts: string[], key: string, root = 'root'): Promise<string> {
  let parent = root
  let path = `${key}:${root}`
  for (const raw of parts) {
    const name = raw.replace(/[\\/]+/g, '-').trim().slice(0, 200) || 'Untitled'
    path = `${path}/${name}`
    const { data: known } = await admin.from('drive_folders').select('folder_id').eq('tenant_id', tenantId).eq('path', path).maybeSingle()
    let stale: string | null = null
    if (known?.folder_id && !String(known.folder_id).startsWith('pending:')) {
      // still there (not deleted / trashed)?
      const f = await drive(token, `/files/${known.folder_id}?fields=id,trashed`).catch(() => null)
      if (f?.id && !f.trashed) {
        parent = known.folder_id
        continue
      }
      stale = known.folder_id
    }
    // only one run makes a folder: the others wait for it (several copies run at once)
    let claim = String((await admin.rpc('drive_folder_claim', { p_tenant: tenantId, p_path: path, p_stale: stale })).data ?? 'create')
    for (let i = 0; claim === 'wait' && i < 30; i++) {
      await new Promise((r) => setTimeout(r, 1000))
      const { data: now } = await admin.from('drive_folders').select('folder_id').eq('tenant_id', tenantId).eq('path', path).maybeSingle()
      if (now?.folder_id && !String(now.folder_id).startsWith('pending:')) claim = String(now.folder_id)
    }
    if (claim === 'wait') throw new Error(`Folder “${name}” is still being made: tried again next run.`)
    if (claim !== 'create') {
      parent = claim
      continue
    }
    try {
      // a folder with this name already there (any capitals: "Bizdock" made by hand counts as "BizDock"); the oldest one
      const found = await drive(token, `/files?${new URLSearchParams({ q: `name contains '${q(name)}' and '${parent}' in parents and mimeType='${FOLDER}' and trashed=false`, fields: 'files(id,name,createdTime)', orderBy: 'createdTime', pageSize: '100' })}`)
      const same = ((found.files ?? []) as { id: string; name: string }[]).find((f) => f.name.trim().toLowerCase() === name.toLowerCase())
      const id = same?.id ?? (await drive(token, '/files?fields=id', { method: 'POST', body: JSON.stringify({ name, mimeType: FOLDER, parents: [parent] }) })).id
      await admin.from('drive_folders').upsert({ tenant_id: tenantId, path, folder_id: id })
      parent = id
    } catch (e) {
      // let the next try make it
      await admin.from('drive_folders').delete().eq('tenant_id', tenantId).eq('path', path).like('folder_id', 'pending:%')
      throw e
    }
  }
  return parent
}

/** a resumable upload's session in Drive → its URL (origin: a browser uploads to it straight) */
export async function uploadSession(token: string, meta: { name: string; parents: string[]; mimeType?: string; appProperties?: Record<string, string> }, size: number | null, origin?: string) {
  const r = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true&fields=id,name,mimeType,size,webViewLink', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json; charset=UTF-8',
      ...(meta.mimeType ? { 'X-Upload-Content-Type': meta.mimeType } : {}),
      ...(size ? { 'X-Upload-Content-Length': String(size) } : {}),
      ...(origin ? { Origin: origin } : {}),
    },
    body: JSON.stringify(meta),
  })
  if (!r.ok) {
    const d = await r.json().catch(() => ({}))
    throw new Error(d?.error?.message ?? `Google Drive error ${r.status}`)
  }
  const url = r.headers.get('location')
  if (!url) throw new Error('Google Drive gave no upload address.')
  return url
}

/** how much of a resumable upload Google already has: { done: file id } or { offset } */
export async function uploadStatus(url: string, size: number): Promise<{ id?: string; offset: number; gone?: boolean }> {
  const r = await fetch(url, { method: 'PUT', headers: { 'Content-Range': `bytes */${size}`, 'Content-Length': '0' } })
  if (r.status === 200 || r.status === 201) return { id: (await r.json().catch(() => ({}))).id, offset: size }
  if (r.status === 308) {
    const range = r.headers.get('range')
    return { offset: range ? Number(range.split('-')[1]) + 1 : 0 }
  }
  await r.body?.cancel()
  return { offset: 0, gone: true }
}

/** BizDock Drive (admin → System Connections): BizDock's own Google Drive login → an access token; a refused login
 *  marks it to reconnect */
export async function platformDriveToken(admin: SupabaseClient): Promise<string> {
  const hit = cache.get('bizdock-drive')
  if (hit && hit.until > Date.now() + 60_000) return hit.token
  const { data: t } = await admin.from('platform_drive_token').select('refresh_token').eq('id', 1).maybeSingle()
  if (!t?.refresh_token) throw new Error('BizDock Drive isn’t connected: admin → System Connections → BizDock Drive → Connect.')
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: await platformSecret(admin, 'GOOGLE_OAUTH_CLIENT_ID'),
      client_secret: await platformSecret(admin, 'GOOGLE_OAUTH_CLIENT_SECRET'),
      refresh_token: String(t.refresh_token),
      grant_type: 'refresh_token',
    }),
  })
  const d = await r.json().catch(() => ({}))
  if (!r.ok || !d.access_token) {
    const msg = `BizDock Drive’s Google login stopped working (${d.error_description ?? d.error ?? r.status}): reconnect it in admin → System Connections.`
    if (d.error === 'invalid_grant') await admin.from('platform_drive').update({ status: 'error', last_error: msg, updated_at: new Date().toISOString() }).eq('id', 1)
    throw new Error(msg)
  }
  cache.set('bizdock-drive', { token: String(d.access_token), until: Date.now() + (Number(d.expires_in) || 3600) * 1000 })
  return String(d.access_token)
}
