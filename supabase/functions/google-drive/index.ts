// google-drive: the client's Google Drive inside BizDock (Drive page), through the workspace's google_drive connection
// (Connect Google Drive). The browser never gets the Google login: every call comes here.
//
// Every call can name the Drive (drive_id: a google_drive connection); without it, the first one connected.
//   POST { action: 'accounts', tenant_id }                       the connected Drives → { accounts: [{ id, label, email, status }] }
//   POST { action: 'list', tenant_id, view: 'my' | 'shared' | 'recent' | 'starred' | 'trash', folder_id?, q?, folders_only? }
//        → { files, path: [{ id, name }] (the folder's breadcrumbs), email }
//   POST { action: 'sizes', tenant_id, ids: [..] }              each folder's size (all files inside, any depth) → { sizes: { id: { bytes, files, folders, partial, counted_at, counting } } }
//        Kept (drive_folder_sizes): shown at once; a new or changed folder is counted here for up to ~15 s, the rest in the
//        background; a count over 1 hour old is done again in the background (the old one shown meanwhile)
//   POST { action: 'size_work' } + header x-cron-secret         the background: carries on counts (cron, every 2 minutes)
//
// platform: true (admin → Drive, BizDock's owners only): BizDock Drive itself (admin → System Connections → BizDock
// Drive) instead of a workspace's Drive; the same actions, no tenant_id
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
import { FOLDER, drive, googleToken, platformDriveToken, uploadSession } from '../_shared/google.ts'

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

// ---- folder sizes (Drive has none: every file inside is added up; kept in drive_folder_sizes) ----
/** a count in progress: folders still to look through (40 at a time, Drive's page of the current batch) and the totals so
 *  far; files / folders: only what is straight inside the folder (its first batch) */
type Scan = { todo: string[]; batch: string[]; page: string; top: boolean; bytes: number; files: number; folders: number }
const freshScan = (folder: string): Scan => ({ todo: [folder], batch: [], page: '', top: true, bytes: 0, files: 0, folders: 0 })
/** counts on until done (true) or the time is up (false: carry on next time) */
async function advance(token: string, s: Scan, stopAt: number): Promise<boolean> {
  while (s.batch.length || s.todo.length) {
    if (Date.now() > stopAt) return false
    if (!s.batch.length) {
      s.batch = s.todo.splice(0, 40)
      s.page = ''
    }
    const qs = new URLSearchParams({
      q: `(${s.batch.map((p) => `'${p}' in parents`).join(' or ')}) and trashed=false`,
      fields: 'nextPageToken,files(id,mimeType,size,quotaBytesUsed)',
      pageSize: '1000',
      supportsAllDrives: 'true',
      includeItemsFromAllDrives: 'true',
      ...(s.page ? { pageToken: s.page } : {}),
    })
    const d = await drive(token, `/files?${qs}`)
    for (const f of (d.files ?? []) as { id: string; mimeType: string; size?: string; quotaBytesUsed?: string }[]) {
      if (f.mimeType === FOLDER) {
        s.todo.push(f.id)
        if (s.top) s.folders++
      } else {
        s.bytes += Number(f.size ?? f.quotaBytesUsed ?? 0) || 0
        if (s.top) s.files++
      }
    }
    s.page = d.nextPageToken ?? ''
    if (!s.page) {
      s.batch = []
      s.top = false
    }
  }
  return true
}
type SizeRow = { integration_id: string; folder_id: string; bytes: number; files: number; folders: number; complete: boolean; counted_at: string | null; scan: Scan | null }
/** a folder's count carried on (when no one else is counting it right now) and saved */
async function countOn(admin: SupabaseClient, token: string, row: SizeRow, stopAt: number): Promise<SizeRow> {
  const { data: mine } = await admin.rpc('drive_size_claim', { p_integration: row.integration_id, p_folder: row.folder_id, p_secs: Math.ceil((stopAt - Date.now()) / 1000) + 30 })
  if (!mine) return row
  const scan = row.scan ?? freshScan(row.folder_id)
  try {
    const done = await advance(token, scan, stopAt)
    const now = new Date().toISOString()
    const patch = done
      ? { bytes: scan.bytes, files: scan.files, folders: scan.folders, complete: true, counted_at: now, scan: null, lease_until: null, updated_at: now }
      : { scan, lease_until: null, updated_at: now }
    await admin.from('drive_folder_sizes').update(patch).eq('integration_id', row.integration_id).eq('folder_id', row.folder_id)
    return { ...row, ...patch } as SizeRow
  } catch (e) {
    await admin.from('drive_folder_sizes').update({ lease_until: null }).eq('integration_id', row.integration_id).eq('folder_id', row.folder_id)
    throw e
  }
}
const shownSize = (r: SizeRow) =>
  r.complete
    ? { bytes: Number(r.bytes), files: r.files, folders: r.folders, partial: false, counted_at: r.counted_at, counting: !!r.scan }
    : { bytes: r.scan?.bytes ?? 0, files: r.scan?.files ?? 0, folders: r.scan?.folders ?? 0, partial: true, counted_at: null, counting: true }
/** BizDock's Drive page changed these folders: they and the folders above them are counted again */
async function sizesChanged(admin: SupabaseClient, token: string, integrationId: string, folders: string[]) {
  const ids = new Set<string>()
  for (const start of folders.filter(Boolean)) {
    let at = start
    for (let i = 0; i < 15 && at && !ids.has(at); i++) {
      ids.add(at)
      const f = await drive(token, `/files/${at}?supportsAllDrives=true&fields=id,parents`).catch(() => null)
      at = f?.parents?.[0] ?? ''
    }
  }
  if (ids.size) await admin.rpc('drive_sizes_dirty', { p_integration: integrationId, p_ids: [...ids] })
}
const id = (s: unknown) => String(s ?? '').replace(/[^\w-]/g, '')
/** BizDock Drive's place among the connections (its folder sizes are kept under it) */
const BIZDOCK_DRIVE = '00000000-0000-0000-0000-00000000b0d0'

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ error: 'Use POST' }, 405)
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } }) as SupabaseClient
  // ---- the background (cron): folder sizes still being counted ----
  const cronHeader = req.headers.get('x-cron-secret')
  if (cronHeader) {
    const { data: secret } = await admin.rpc('workflow_cron_secret')
    if (!secret || cronHeader !== secret) return json({ error: 'Not allowed' }, 401)
    const stopAt = Date.now() + 110_000
    const { data: rows } = await admin
      .from('drive_folder_sizes')
      .select('integration_id, folder_id, bytes, files, folders, complete, counted_at, scan, lease_until')
      .not('scan', 'is', null)
      .or(`lease_until.is.null,lease_until.lt.${new Date().toISOString()}`)
      .order('opened_at', { ascending: false })
      .limit(30)
    let done = 0
    const tokens = new Map<string, string>()
    for (const r of (rows ?? []) as SizeRow[]) {
      if (Date.now() > stopAt) break
      try {
        if (!tokens.has(r.integration_id))
          tokens.set(r.integration_id, r.integration_id === BIZDOCK_DRIVE ? await platformDriveToken(admin) : await googleToken(admin, r.integration_id))
        const after = await countOn(admin, tokens.get(r.integration_id)!, r, stopAt)
        if (!after.scan) done++
      } catch {
        // a Drive that stopped working: left for later
      }
    }
    return json({ looked: (rows ?? []).length, done })
  }
  const asCaller = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } },
  })
  const { data: me } = await asCaller.auth.getUser()
  if (!me.user) return json({ error: 'Please log in again.' }, 401)
  const b = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const action = String(b.action ?? '')
  const tenantId = String(b.tenant_id ?? '')
  if (!NEED[action]) return json({ error: 'Unknown action' }, 400)
  type Conn = { id: string; label: string | null; status: string; is_enabled: boolean; config: Record<string, string> | null; owner_member_id: string | null; access_members: string[] | null }
  const platform = b.platform === true
  let conn: Conn
  if (platform) {
    // admin → Drive: BizDock Drive, for BizDock's owners only
    const { data: owner } = await admin.from('platform_owners').select('user_id').eq('user_id', me.user.id).maybeSingle()
    if (!owner) return json({ error: 'Only BizDock’s owners can open BizDock Drive.' }, 403)
    const { data: pd } = await admin.from('platform_drive').select('google_email, status').eq('id', 1).maybeSingle()
    const on = pd && pd.status !== 'off' && pd.google_email
    if (action === 'accounts') return json({ accounts: on ? [{ id: BIZDOCK_DRIVE, label: 'BizDock Drive', email: pd!.google_email, status: pd!.status }] : [] })
    if (!on) return json({ error: 'BizDock Drive isn’t connected: System Connections → BizDock Drive.', not_connected: true }, 400)
    conn = { id: BIZDOCK_DRIVE, label: 'BizDock Drive', status: pd!.status, is_enabled: true, config: { google_email: String(pd!.google_email) }, owner_member_id: null, access_members: null }
  } else {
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
    const all = (conns ?? []) as Conn[]
    const drives = all.filter((c) => c.is_enabled && (c.owner_member_id ? c.owner_member_id === myId : !!may && (!c.access_members?.length || c.access_members.includes(myId))))
    if (action === 'accounts')
      return json({
        accounts: drives.map((c) => ({ id: c.id, label: c.label || c.config?.google_email || 'Google Drive', email: c.config?.google_email ?? '', status: c.status, personal: !!c.owner_member_id })),
      })
    const found = drives.find((c) => c.id === String(b.drive_id ?? '')) ?? drives[0]
    if (!found) {
      if (!may && !all.some((c) => c.owner_member_id === myId)) return json({ error: 'You don’t have access to do this in Drive.' }, 403)
      return json({ error: 'Google Drive isn’t connected: System Connections → Google Drive, or My Profile → My connections.', not_connected: true }, 400)
    }
    conn = found
  }
  const email = String((conn.config as Record<string, string> | null)?.google_email ?? '')

  try {
    const token = platform ? await platformDriveToken(admin) : await googleToken(admin, conn.id)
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
      if ((view === 'my' || folder) && !platform) {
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
      // kept sizes at once; a new folder (or one BizDock's page changed) counted here for up to ~15 s, the rest in the
      // background; one over 1 hour old: the kept size now, counted again in the background
      const ids = [...new Set((Array.isArray(b.ids) ? b.ids : []).map(id).filter(Boolean))].slice(0, 50)
      const now = new Date().toISOString()
      // the page just finished an upload into these (the browser sends files straight to Google): counted again
      const changed = (Array.isArray(b.changed) ? b.changed : []).map(id).filter(Boolean).slice(0, 5)
      if (changed.length) await sizesChanged(admin, token, conn.id, changed).catch(() => undefined)
      const { data: had } = await admin.from('drive_folder_sizes').select('integration_id, folder_id, bytes, files, folders, complete, counted_at, scan').eq('integration_id', conn.id).in('folder_id', ids)
      const byId = new Map(((had ?? []) as SizeRow[]).map((r) => [r.folder_id, r]))
      const fresh = ids.filter((f) => !byId.has(f))
      if (fresh.length) {
        const rows = fresh.map((f) => ({ integration_id: conn.id, folder_id: f, scan: freshScan(f), opened_at: now }))
        await admin.from('drive_folder_sizes').upsert(rows, { onConflict: 'integration_id,folder_id', ignoreDuplicates: true })
        for (const r of rows) byId.set(r.folder_id, { ...r, bytes: 0, files: 0, folders: 0, complete: false, counted_at: null } as SizeRow)
      }
      const seen = ids.filter((f) => !fresh.includes(f))
      if (seen.length) await admin.from('drive_folder_sizes').update({ opened_at: now }).eq('integration_id', conn.id).in('folder_id', seen)
      const old = ids.filter((f) => {
        const r = byId.get(f)!
        return r.complete && !r.scan && Date.parse(String(r.counted_at ?? 0)) < Date.now() - 3_600_000
      })
      if (old.length) await admin.rpc('drive_sizes_dirty', { p_integration: conn.id, p_ids: old })
      const stopAt = Date.now() + 15_000
      const out: Record<string, ReturnType<typeof shownSize>> = {}
      await Promise.all(
        ids.map(async (f) => {
          let r = byId.get(f)!
          // counted here: new, unfinished, or changed by BizDock's page (not merely old: that one waits for the background)
          if (r.scan && !old.includes(f)) r = await countOn(admin, token, r, stopAt).catch(() => r)
          out[f] = { ...shownSize(r), counting: !!r.scan || old.includes(f) }
        }),
      )
      return json({ sizes: out })
    }

    if (action === 'folder') {
      const name = String(b.name ?? '').trim().slice(0, 200)
      if (!name) return json({ error: 'Give the folder a name.' }, 400)
      const d = await drive(token, `/files?supportsAllDrives=true&fields=id`, { method: 'POST', body: JSON.stringify({ name, mimeType: FOLDER, parents: [id(b.parent_id) || 'root'] }) })
      await sizesChanged(admin, token, conn.id, [id(b.parent_id)]).catch(() => undefined)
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
      await sizesChanged(admin, token, conn.id, [id(b.parent_id)]).catch(() => undefined)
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
      const touched = new Set<string>([to])
      for (const fid of ids) {
        try {
          const f = await drive(token, `/files/${fid}?supportsAllDrives=true&fields=parents`)
          for (const p of (f.parents ?? []) as string[]) touched.add(p)
          const from = ((f.parents ?? []) as string[]).filter((p) => p !== to).join(',')
          if (!from && (f.parents ?? []).includes(to)) continue
          const qs = new URLSearchParams({ supportsAllDrives: 'true', fields: 'id', addParents: to, ...(from ? { removeParents: from } : {}) })
          await drive(token, `/files/${fid}?${qs}`, { method: 'PATCH', body: '{}' })
          moved++
        } catch (e) {
          failed.push((e as Error).message)
        }
      }
      if (moved) await sizesChanged(admin, token, conn.id, [...touched].filter((x) => x !== 'root')).catch(() => undefined)
      if (!moved && failed.length) return json({ error: failed[0] }, 400)
      return json({ moved, failed: failed.length })
    }
    if (action === 'star') {
      await drive(token, `/files/${id(b.id)}?supportsAllDrives=true&fields=id`, { method: 'PATCH', body: JSON.stringify({ starred: !!b.starred }) })
      return json({ ok: true })
    }
    if (action === 'trash' || action === 'restore') {
      const was = await drive(token, `/files/${id(b.id)}?supportsAllDrives=true&fields=parents`).catch(() => null)
      await drive(token, `/files/${id(b.id)}?supportsAllDrives=true&fields=id`, { method: 'PATCH', body: JSON.stringify({ trashed: action === 'trash' }) })
      await sizesChanged(admin, token, conn.id, ((was?.parents ?? []) as string[]).filter((x) => x !== 'root')).catch(() => undefined)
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
