// google-drive: the client's Google Drive inside BizDock (Drive page), through the workspace's google_drive connection
// (Connect Google Drive). The browser never gets the Google login: every call comes here.
//
// Every call can name the Drive (drive_id: a google_drive connection); without it, the first one connected.
//   POST { action: 'accounts', tenant_id }                       the connected Drives → { accounts: [{ id, label, email, status }] }
//   POST { action: 'list', tenant_id, view: 'my' | 'shared' | 'recent' | 'starred' | 'trash', folder_id?, q?, folders_only? }
//        → { files, path: [{ id, name }] (the folder's breadcrumbs), email }
//   POST { action: 'sizes', tenant_id, ids: [..] }              each folder's size (all files inside, any depth) → { sizes: { id: { bytes, files, folders, partial } } }
//   POST { action: 'about', tenant_id }                          → { email, used, limit }
//   POST { action: 'folder', tenant_id, parent_id?, name }       new folder → { id }
//   POST { action: 'upload', tenant_id, parent_id?, name, mime?, size, origin }  → { url }: the browser PUTs the file to url
//   POST { action: 'rename', tenant_id, id, name }
//   POST { action: 'move', tenant_id, ids: [..], to }           drag and drop: into folder `to` (no `to` = My Drive) → { moved, failed }
//   POST { action: 'star', tenant_id, id, starred }
//   POST { action: 'trash', tenant_id, id } / { action: 'restore', tenant_id, id }   (Drive's trash; nothing is deleted for good)
//   POST { action: 'download', tenant_id, id }                   the file itself (Google Docs / Sheets / Slides: as PDF)
//
// Who: Drive page permissions (drive: view / add / edit / delete) or System Connections.
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2.49.4'
import { FOLDER, drive, googleToken, uploadSession } from '../_shared/google.ts'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Expose-Headers': 'content-type, content-disposition, content-length',
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
const FIELDS = 'id,name,mimeType,size,modifiedTime,viewedByMeTime,trashedTime,explicitlyTrashed,iconLink,thumbnailLink,webViewLink,starred,trashed,ownedByMe,owners(displayName,emailAddress),shared,parents'
const NEED: Record<string, string> = { accounts: 'view', list: 'view', about: 'view', download: 'view', sizes: 'view', folder: 'add', upload: 'add', rename: 'edit', move: 'edit', star: 'edit', restore: 'edit', trash: 'delete' }
const q = (s: string) => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")
const id = (s: unknown) => String(s ?? '').replace(/[^\w-]/g, '')

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ error: 'Use POST' }, 405)
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } }) as SupabaseClient
  const asCaller = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } },
  })
  const { data: me } = await asCaller.auth.getUser()
  if (!me.user) return json({ error: 'Please log in again.' }, 401)
  const b = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const action = String(b.action ?? '')
  const tenantId = String(b.tenant_id ?? '')
  if (!NEED[action]) return json({ error: 'Unknown action' }, 400)
  // the business's Drives: by Drive permission (and, when the Drive is limited to some members, only them);
  // the caller's own (personal) Drives: always theirs, nobody else's
  const { data: may } = await asCaller.rpc('can_use_drive', { p_tenant: tenantId, p_action: NEED[action] })
  const { data: mine } = await admin.from('tenant_members').select('id').eq('tenant_id', tenantId).eq('user_id', me.user.id).maybeSingle()
  const myId = (mine as { id: string } | null)?.id ?? ''
  if (!myId) return json({ error: 'You aren’t a member of this workspace.' }, 403)

  const { data: conns } = await admin
    .from('integrations')
    .select('id, label, status, is_enabled, config, connected_at, owner_member_id, access_members')
    .eq('tenant_id', tenantId)
    .eq('provider', 'google_drive')
    .order('connected_at')
  type Conn = { id: string; label: string | null; status: string; is_enabled: boolean; config: Record<string, string> | null; owner_member_id: string | null; access_members: string[] | null }
  const all = (conns ?? []) as Conn[]
  const drives = all.filter((c) => c.is_enabled && (c.owner_member_id ? c.owner_member_id === myId : !!may && (!c.access_members?.length || c.access_members.includes(myId))))
  if (action === 'accounts')
    return json({
      accounts: drives.map((c) => ({ id: c.id, label: c.label || c.config?.google_email || 'Google Drive', email: c.config?.google_email ?? '', status: c.status, personal: !!c.owner_member_id })),
    })
  const conn = drives.find((c) => c.id === String(b.drive_id ?? '')) ?? drives[0]
  if (!conn) {
    if (!may && !all.some((c) => c.owner_member_id === myId)) return json({ error: 'You don’t have access to do this in Drive.' }, 403)
    return json({ error: 'Google Drive isn’t connected: System Connections → Google Drive, or My Profile → My connections.', not_connected: true }, 400)
  }
  const email = String((conn.config as Record<string, string> | null)?.google_email ?? '')

  try {
    const token = await googleToken(admin, conn.id)
    const all = 'supportsAllDrives=true&includeItemsFromAllDrives=true'

    if (action === 'list') {
      const view = String(b.view ?? 'my')
      const folder = id(b.folder_id)
      const search = String(b.q ?? '').trim()
      let query = 'trashed=false'
      let orderBy = 'folder,name'
      if (search) query = `(name contains '${q(search)}' or fullText contains '${q(search)}') and trashed=${view === 'trash'}`
      else if (folder) query = `'${folder}' in parents and trashed=${view === 'trash'}`
      else if (view === 'my') query = `'root' in parents and trashed=false`
      else if (view === 'shared') query = 'sharedWithMe=true and trashed=false'
      else if (view === 'starred') query = 'starred=true and trashed=false'
      else if (view === 'trash') query = 'trashed=true'
      else if (view === 'recent') {
        query = `trashed=false and mimeType!='${FOLDER}'`
        orderBy = 'viewedByMeTime desc'
      }
      if (search) orderBy = 'modifiedTime desc'
      // the folder picker (Zoom → Save recordings in Google Drive): folders only
      if (b.folders_only) query += ` and mimeType='${FOLDER}'`
      // everything in the folder (up to 1,000; recent: 100), the page pages it
      const files: unknown[] = []
      let pageToken = ''
      const max = view === 'recent' && !folder && !search ? 100 : 1000
      do {
        const d = await drive(
          token,
          `/files?${all}&${new URLSearchParams({ q: query, orderBy, pageSize: String(Math.min(max, 1000)), fields: `nextPageToken,files(${FIELDS})`, ...(pageToken ? { pageToken } : {}) })}`,
        )
        files.push(...(d.files ?? []))
        pageToken = d.nextPageToken ?? ''
      } while (pageToken && files.length < max)
      // the folder's breadcrumbs (up to My Drive)
      const path: { id: string; name: string }[] = []
      let at = folder
      for (let i = 0; at && i < 12; i++) {
        const f = await drive(token, `/files/${at}?supportsAllDrives=true&fields=id,name,parents`).catch(() => null)
        if (!f?.id) break
        if (!f.parents?.length) break
        path.unshift({ id: f.id, name: f.name })
        at = f.parents[0]
      }
      // Trash like Google Drive's: only what was put there itself (not each file inside a trashed folder), newest first
      let out = files as { explicitlyTrashed?: boolean; trashedTime?: string }[]
      if (view === 'trash' && !folder && !search) {
        out = out.filter((f) => f.explicitlyTrashed !== false).sort((a, b) => String(b.trashedTime ?? '').localeCompare(String(a.trashedTime ?? '')))
      }
      // Zoom recordings BizDock is saving into this Drive right now: the folders being filled (the meeting's folder and the
      // folders above it) and, inside the open folder, the files still on their way
      const incoming: { folders: string[]; files: { name: string; size: number; done: number; status: string }[] } = { folders: [], files: [] }
      if (view === 'my' || folder) {
        const { data: busy } = await admin
          .from('meeting_recordings')
          .select('id, drive_folder_id')
          .eq('tenant_id', tenantId)
          .eq('drive_integration_id', conn.id)
          .in('drive_status', ['waiting', 'copying'])
          .not('drive_folder_id', 'is', null)
          .limit(50)
        const rows = (busy ?? []) as { id: string; drive_folder_id: string }[]
        if (rows.length) {
          const ids = new Set(rows.map((r) => r.drive_folder_id))
          const { data: paths } = await admin.from('drive_folders').select('path, folder_id').eq('tenant_id', tenantId).like('path', `${conn.id}:%`)
          const known = (paths ?? []) as { path: string; folder_id: string }[]
          for (const p of known.filter((x) => ids.has(x.folder_id))) {
            for (const up of known) if (p.path === up.path || p.path.startsWith(`${up.path}/`)) ids.add(up.folder_id)
            // the picked folder the path starts from (<drive>:<root>/…)
            const root = p.path.slice(conn.id.length + 1).split('/')[0]
            if (root && root !== 'root') ids.add(root)
          }
          incoming.folders = [...ids]
          const here = rows.filter((r) => r.drive_folder_id === folder).map((r) => r.id)
          if (here.length) {
            const { data: fl } = await admin.from('drive_copy_files').select('name, size, bytes_done, status').in('recording_id', here).neq('status', 'done').order('name')
            incoming.files = ((fl ?? []) as { name: string; size: number | null; bytes_done: number | null; status: string }[]).map((f) => ({
              name: f.name,
              size: Number(f.size) || 0,
              done: Number(f.bytes_done) || 0,
              status: f.status,
            }))
          }
        }
      }
      return json({ files: out.slice(0, max), path, email, incoming })
    }

    if (action === 'about') {
      const d = await drive(token, '/about?fields=user(emailAddress),storageQuota(limit,usage)')
      return json({ email: d.user?.emailAddress ?? email, used: Number(d.storageQuota?.usage ?? 0), limit: d.storageQuota?.limit ? Number(d.storageQuota.limit) : null })
    }

    if (action === 'sizes') {
      // a folder's size: every file inside it, any depth (Drive doesn't keep folder sizes); big ones stop at ~15 s → partial.
      // files / folders: only what is straight inside it (not in its subfolders)
      const ids = (Array.isArray(b.ids) ? b.ids : []).map(id).filter(Boolean).slice(0, 50)
      const stop = Date.now() + 15_000
      const one = async (root: string) => {
        let bytes = 0
        let files = 0
        let folders = 0
        let todo = [root]
        let top = true
        while (todo.length) {
          if (Date.now() > stop) return { bytes, files, folders, partial: true }
          const batch = todo.splice(0, 40)
          let page = ''
          do {
            const qs = new URLSearchParams({
              q: `(${batch.map((p) => `'${p}' in parents`).join(' or ')}) and trashed=false`,
              fields: 'nextPageToken,files(id,mimeType,size,quotaBytesUsed)',
              pageSize: '1000',
              supportsAllDrives: 'true',
              includeItemsFromAllDrives: 'true',
              ...(page ? { pageToken: page } : {}),
            })
            const d = await drive(token, `/files?${qs}`)
            for (const f of (d.files ?? []) as { id: string; mimeType: string; size?: string; quotaBytesUsed?: string }[]) {
              if (f.mimeType === FOLDER) {
                todo.push(f.id)
                if (top) folders++
              } else {
                bytes += Number(f.size ?? f.quotaBytesUsed ?? 0) || 0
                if (top) files++
              }
            }
            page = d.nextPageToken ?? ''
          } while (page && Date.now() < stop)
          if (page) return { bytes, files, folders, partial: true }
          top = false
        }
        return { bytes, files, folders, partial: false }
      }
      const out: Record<string, { bytes: number; files: number; folders: number; partial: boolean }> = {}
      await Promise.all(ids.map(async (f) => (out[f] = await one(f).catch(() => ({ bytes: 0, files: 0, folders: 0, partial: true })))))
      return json({ sizes: out })
    }

    if (action === 'folder') {
      const name = String(b.name ?? '').trim().slice(0, 200)
      if (!name) return json({ error: 'Give the folder a name.' }, 400)
      const d = await drive(token, `/files?supportsAllDrives=true&fields=id`, { method: 'POST', body: JSON.stringify({ name, mimeType: FOLDER, parents: [id(b.parent_id) || 'root'] }) })
      return json({ id: d.id })
    }

    if (action === 'upload') {
      const name = String(b.name ?? '').trim().slice(0, 250)
      if (!name) return json({ error: 'The file has no name.' }, 400)
      const origin = String(b.origin ?? '')
      const url = await uploadSession(
        token,
        { name, parents: [id(b.parent_id) || 'root'], ...(b.mime ? { mimeType: String(b.mime) } : {}) },
        Number(b.size) || null,
        /^https?:\/\/[\w.-]+(:\d+)?$/.test(origin) ? origin : undefined,
      )
      return json({ url })
    }

    if (action === 'rename') {
      const name = String(b.name ?? '').trim().slice(0, 250)
      if (!name) return json({ error: 'Give it a name.' }, 400)
      await drive(token, `/files/${id(b.id)}?supportsAllDrives=true&fields=id`, { method: 'PATCH', body: JSON.stringify({ name }) })
      return json({ ok: true })
    }
    if (action === 'move') {
      // drag and drop: files / folders into another folder of the same Drive
      const to = id(b.to) || 'root'
      const ids = (Array.isArray(b.ids) ? b.ids : [b.id]).map(id).filter(Boolean).slice(0, 100)
      if (!ids.length) return json({ error: 'Nothing to move.' }, 400)
      if (ids.includes(to)) return json({ error: 'A folder can’t go inside itself.' }, 400)
      let moved = 0
      const failed: string[] = []
      for (const fid of ids) {
        try {
          const f = await drive(token, `/files/${fid}?supportsAllDrives=true&fields=parents`)
          const from = ((f.parents ?? []) as string[]).filter((p) => p !== to).join(',')
          if (!from && (f.parents ?? []).includes(to)) continue
          const qs = new URLSearchParams({ supportsAllDrives: 'true', fields: 'id', addParents: to, ...(from ? { removeParents: from } : {}) })
          await drive(token, `/files/${fid}?${qs}`, { method: 'PATCH', body: '{}' })
          moved++
        } catch (e) {
          failed.push((e as Error).message)
        }
      }
      if (!moved && failed.length) return json({ error: failed[0] }, 400)
      return json({ moved, failed: failed.length })
    }
    if (action === 'star') {
      await drive(token, `/files/${id(b.id)}?supportsAllDrives=true&fields=id`, { method: 'PATCH', body: JSON.stringify({ starred: !!b.starred }) })
      return json({ ok: true })
    }
    if (action === 'trash' || action === 'restore') {
      await drive(token, `/files/${id(b.id)}?supportsAllDrives=true&fields=id`, { method: 'PATCH', body: JSON.stringify({ trashed: action === 'trash' }) })
      return json({ ok: true })
    }

    if (action === 'download') {
      const f = await drive(token, `/files/${id(b.id)}?supportsAllDrives=true&fields=id,name,mimeType,size`)
      const google = String(f.mimeType ?? '').startsWith('application/vnd.google-apps.')
      if (f.mimeType === FOLDER) return json({ error: 'A folder can’t be downloaded.' }, 400)
      const url = google ? `https://www.googleapis.com/drive/v3/files/${f.id}/export?mimeType=application/pdf` : `https://www.googleapis.com/drive/v3/files/${f.id}?alt=media&supportsAllDrives=true`
      const r = await fetch(url, { headers: { Authorization: `Bearer ${token}` } })
      if (!r.ok || !r.body) {
        const d = await r.json().catch(() => ({}))
        return json({ error: d?.error?.message ?? `Google Drive error ${r.status}` }, 400)
      }
      const name = google ? `${f.name}.pdf` : String(f.name)
      return new Response(r.body, {
        headers: {
          ...cors,
          'Content-Type': google ? 'application/pdf' : (r.headers.get('content-type') ?? 'application/octet-stream'),
          'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(name)}`,
          ...(r.headers.get('content-length') ? { 'Content-Length': r.headers.get('content-length')! } : {}),
        },
      })
    }
    return json({ error: 'Unknown action' }, 400)
  } catch (e) {
    return json({ error: (e as Error).message }, 400)
  }
})
