import { supabase } from '@/lib/supabase'

/** BizDock Drive: BizDock's own Google Drive, a copy of every client's recordings (admin → System Connections) */
export type BizDockDrive = {
  google_email: string | null
  root_folder_id: string | null
  root_folder_name: string | null
  status: 'off' | 'connected' | 'error'
  last_error: string | null
  cleanup: 'off' | 'video' | 'all'
  migrate_old: boolean
  connected_at: string | null
  updated_at: string
}
export type BizDockDriveProgress = {
  tenant_name: string
  kind: 'zoom' | 'callyzer' | 'ai_call'
  files: number
  done: number
  waiting: number
  failed: number
  bytes: number
  bytes_done: number
  cleaned: number
  cleaned_bytes: number
  last_error: string | null
}
export type DriveFolder = { id: string; name: string }

export const KIND_LABEL: Record<BizDockDriveProgress['kind'], string> = { zoom: 'Zoom', callyzer: 'Callyzer Recording', ai_call: 'AI Call Recording' }

async function call<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke('bizdock-drive', { body })
  if (error) {
    const ctx = (error as { context?: Response }).context
    const payload = ctx && typeof ctx.json === 'function' ? await ctx.json().catch(() => null) : null
    throw new Error(payload?.error ?? error.message)
  }
  if (data?.error) throw new Error(data.error)
  return data as T
}

export async function bizdockDriveStatus(): Promise<BizDockDrive | null> {
  const { data, error } = await supabase.from('platform_drive').select('*').eq('id', 1).maybeSingle()
  if (error) throw new Error(error.message)
  return (data as BizDockDrive | null) ?? null
}

export async function bizdockDriveProgress(): Promise<BizDockDriveProgress[]> {
  const { data, error } = await supabase.rpc('admin_platform_drive_progress')
  if (error) throw new Error(error.message)
  return ((data ?? []) as BizDockDriveProgress[]).map((x) => ({ ...x, files: Number(x.files), done: Number(x.done), waiting: Number(x.waiting), failed: Number(x.failed), bytes: Number(x.bytes), bytes_done: Number(x.bytes_done), cleaned: Number(x.cleaned), cleaned_bytes: Number(x.cleaned_bytes) }))
}

/** Connect / Reconnect: Google's login in a popup; it comes back to this page */
export async function bizdockDriveStart() {
  return await call<{ url: string }>({ action: 'start', back: `${window.location.origin}/connections` })
}

export async function bizdockDriveFolders(parent?: string) {
  return await call<{ folders: DriveFolder[]; path: DriveFolder[] }>({ action: 'folders', parent: parent ?? 'root' })
}

export async function bizdockDriveNewFolder(parent: string, name: string) {
  return await call<DriveFolder>({ action: 'new_folder', parent, name })
}

export async function bizdockDriveSetRoot(id: string) {
  return await call<{ ok: true; name: string }>({ action: 'set_root', id })
}

export async function bizdockDriveSettings(s: { cleanup?: BizDockDrive['cleanup']; migrate?: boolean }) {
  const { error } = await supabase.rpc('admin_platform_drive_settings', { p_cleanup: s.cleanup ?? null, p_migrate: s.migrate ?? null })
  if (error) throw new Error(error.message)
}

export const gb = (bytes: number) =>
  bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : bytes >= 1024 ** 2 ? `${(bytes / 1024 ** 2).toFixed(bytes >= 100 * 1024 ** 2 ? 0 : 1)} MB` : bytes > 0 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : '0 MB'
