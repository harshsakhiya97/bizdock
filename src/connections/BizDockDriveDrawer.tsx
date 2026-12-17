import { useCallback, useEffect, useState } from 'react'
import { ChevronRight, CircleAlert, Folder, FolderPlus, HardDrive, PlugZap, RefreshCw, Trash2 } from 'lucide-react'
import { Drawer } from '@/components/Drawer'
import { Checkbox, Hint, Label } from '@/components/Field'
import { ConfirmModal } from '@/components/ui'
import { cn } from '@/lib/cn'
import {
  bizdockDriveFolders,
  bizdockDriveNewFolder,
  bizdockDriveProgress,
  bizdockDriveSetRoot,
  bizdockDriveSettings,
  bizdockDriveStart,
  gb,
  KIND_LABEL,
  type BizDockDrive,
  type BizDockDriveProgress,
  type DriveFolder,
} from './bizdockDrive'

const CLEANUP: { value: BizDockDrive['cleanup']; label: string; hint: string }[] = [
  { value: 'off', label: 'Off', hint: 'BizDock keeps its own copy of every recording too.' },
  { value: 'video', label: 'Meeting videos only', hint: 'Frees most of the space. Recordings stay playable as audio in BizDock; the video is in Drive.' },
  { value: 'all', label: 'Meeting videos and audio', hint: 'Frees the most. Nothing plays inside BizDock until the video player is built (it’s all in Drive). Audio goes only after its AI transcript.' },
]

/**
 * BizDock Drive (admin → System Connections): connect BizDock's own Google Drive, pick its folder, copy existing
 * recordings too, Remove BizDock's copy, and how far the copying is (per client).
 */
export function BizDockDriveDrawer({ open, status, onClose, onChanged }: { open: boolean; status: BizDockDrive | null; onClose: () => void; onChanged: (msg?: string) => void }) {
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [picking, setPicking] = useState(false)
  const [folders, setFolders] = useState<DriveFolder[] | null>(null)
  const [path, setPath] = useState<DriveFolder[]>([])
  const [at, setAt] = useState('root')
  const [search, setSearch] = useState('')
  const [newName, setNewName] = useState<string | null>(null)
  const [progress, setProgress] = useState<BizDockDriveProgress[] | null>(null)
  const [confirm, setConfirm] = useState<{ kind: 'cleanup'; value: BizDockDrive['cleanup'] } | { kind: 'migrate' } | null>(null)
  const connected = status?.status === 'connected'

  const loadProgress = useCallback(() => {
    bizdockDriveProgress().then(setProgress, () => undefined)
  }, [])
  useEffect(() => {
    if (!open) return
    setError(null)
    setPicking(connected && !status?.root_folder_id)
    loadProgress()
    const t = window.setInterval(loadProgress, 15_000)
    return () => window.clearInterval(t)
  }, [open, connected, status?.root_folder_id, loadProgress])

  const openFolder = useCallback(async (id: string) => {
    setFolders(null)
    setSearch('')
    setError(null)
    try {
      const r = await bizdockDriveFolders(id)
      setFolders(r.folders)
      setPath(r.path)
      setAt(id)
    } catch (e) {
      setError((e as Error).message)
      setFolders([])
    }
  }, [])
  useEffect(() => {
    if (open && picking) void openFolder('root')
  }, [open, picking, openFolder])

  async function connect() {
    setError(null)
    setBusy('connect')
    try {
      const { url } = await bizdockDriveStart()
      const w = window.open(url, 'bizdock-drive', 'width=520,height=680')
      // the popup comes back to /connections, which tells this page and closes; also checked when it's closed
      const done = (msg?: string) => {
        window.removeEventListener('message', onMsg)
        window.clearInterval(t)
        setBusy(null)
        onChanged(msg)
      }
      const onMsg = (e: MessageEvent) => {
        if (e.origin !== window.location.origin || !e.data?.bizdockDrive) return
        done(String(e.data.message ?? ''))
      }
      window.addEventListener('message', onMsg)
      const t = window.setInterval(() => {
        if (!w || w.closed) done()
      }, 1000)
    } catch (e) {
      setError((e as Error).message)
      setBusy(null)
    }
  }

  // New folder: made inside the folder that's open, then opened
  async function makeFolder() {
    const name = (newName ?? '').trim()
    if (!name) return
    setBusy('new')
    setError(null)
    try {
      const f = await bizdockDriveNewFolder(at, name)
      setNewName(null)
      await openFolder(f.id)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  async function useFolder() {
    setBusy('root')
    setError(null)
    try {
      const r = await bizdockDriveSetRoot(at)
      setPicking(false)
      onChanged(`Every client’s recordings now go into “${r.name}”.`)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  async function save(s: { cleanup?: BizDockDrive['cleanup']; migrate?: boolean }, msg: string) {
    setBusy('settings')
    setError(null)
    try {
      await bizdockDriveSettings(s)
      onChanged(msg)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(null)
      setConfirm(null)
    }
  }

  const shown = (folders ?? []).filter((f) => !search.trim() || f.name.toLowerCase().includes(search.trim().toLowerCase()))
  const totals = (progress ?? []).reduce(
    (t, x) => ({ files: t.files + x.files, done: t.done + x.done, failed: t.failed + x.failed, bytes: t.bytes + x.bytes, bytesDone: t.bytesDone + x.bytes_done, freed: t.freed + x.cleaned_bytes }),
    { files: 0, done: 0, failed: 0, bytes: 0, bytesDone: 0, freed: 0 },
  )

  return (
    <Drawer open={open} onClose={onClose} title="BizDock Drive" width={680}>
      <div className="stack">
        {error && <div className="alert alert-error small">{error}</div>}

        <section className="stack" style={{ gap: 8 }}>
          <Label>Google Drive</Label>
          {connected || status?.status === 'error' ? (
            <div className="row" style={{ justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
              <span>
                <b>{status?.google_email ?? 'Google login'}</b>{' '}
                <span className={cn('badge', connected ? 'badge-success' : 'badge-danger')}>{connected ? 'Connected' : 'Needs reconnecting'}</span>
              </span>
              <button type="button" className="btn btn-outline btn-sm" disabled={!!busy} onClick={() => void connect()}>
                <RefreshCw size={14} /> {busy === 'connect' ? 'Waiting for Google…' : 'Reconnect'}
              </button>
            </div>
          ) : (
            <div className="row" style={{ gap: 8 }}>
              <button type="button" className="btn btn-primary btn-sm" disabled={!!busy} onClick={() => void connect()}>
                <PlugZap size={14} /> {busy === 'connect' ? 'Waiting for Google…' : 'Connect Google Drive'}
              </button>
            </div>
          )}
          {status?.status === 'error' && status.last_error && (
            <div className="int-err">
              <CircleAlert size={14} /> {status.last_error}
            </div>
          )}
          <Hint>Log in with the Google account whose Drive keeps the recordings (your 5 TB Drive). Google shows “unverified app” once: Advanced → Go to BizDock.</Hint>
        </section>

        {connected && (
          <section className="stack" style={{ gap: 8 }}>
            <Label>Folder</Label>
            {!picking ? (
              <div className="row" style={{ justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                <span className="row" style={{ gap: 6, alignItems: 'center' }}>
                  <Folder size={16} /> <b>{status?.root_folder_name ?? 'Not picked yet'}</b>
                </span>
                <button type="button" className="btn btn-outline btn-sm" onClick={() => setPicking(true)}>
                  {status?.root_folder_id ? 'Change folder' : 'Pick folder'}
                </button>
              </div>
            ) : (
              <div className="bzd-picker">
                <div className="bzd-path small">
                  <button type="button" className="link-btn" onClick={() => void openFolder('root')}>
                    My Drive
                  </button>
                  {path.map((p) => (
                    <span key={p.id}>
                      <ChevronRight size={12} />
                      <button type="button" className="link-btn" onClick={() => void openFolder(p.id)}>
                        {p.name}
                      </button>
                    </span>
                  ))}
                </div>
                <div className="row" style={{ gap: 8 }}>
                  <input className="input" style={{ flex: 1 }} placeholder="Search folders here" value={search} onChange={(e) => setSearch(e.target.value)} />
                  <button type="button" className="btn btn-outline btn-sm" onClick={() => setNewName(newName === null ? '' : null)}>
                    <FolderPlus size={14} /> New folder
                  </button>
                </div>
                {newName !== null && (
                  <div className="row" style={{ gap: 8 }}>
                    <input
                      className="input"
                      style={{ flex: 1 }}
                      autoFocus
                      placeholder={`New folder in ${path.length ? path[path.length - 1].name : 'My Drive'}, e.g. BizDock Storage`}
                      value={newName}
                      onChange={(e) => setNewName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void makeFolder()
                        if (e.key === 'Escape') setNewName(null)
                      }}
                    />
                    <button type="button" className="btn btn-primary btn-sm" disabled={!newName.trim() || busy === 'new'} onClick={() => void makeFolder()}>
                      {busy === 'new' ? 'Creating…' : 'Create'}
                    </button>
                  </div>
                )}
                <div className="bzd-list">
                  {!folders ? (
                    <div className="muted small">Loading…</div>
                  ) : !shown.length ? (
                    <div className="muted small">{folders.length ? 'No folder matches.' : 'No folders in here.'}</div>
                  ) : (
                    shown.map((f) => (
                      <button key={f.id} type="button" className="bzd-item" onClick={() => void openFolder(f.id)}>
                        <Folder size={14} /> {f.name}
                      </button>
                    ))
                  )}
                </div>
                <div className="row" style={{ gap: 8, justifyContent: 'flex-end' }}>
                  {status?.root_folder_id && (
                    <button type="button" className="btn btn-outline btn-sm" onClick={() => setPicking(false)}>
                      Cancel
                    </button>
                  )}
                  <button type="button" className="btn btn-primary btn-sm" disabled={at === 'root' || busy === 'root'} onClick={() => void useFolder()}>
                    {busy === 'root' ? 'Saving…' : `Use ${path.length ? `“${path[path.length - 1].name}”` : 'this folder'}`}
                  </button>
                </div>
                <Hint>Open the folder the recordings should go in (e.g. make “BizDock Storage” in Drive first), then Use it. Inside it: one folder per client, then Zoom, Callyzer Recording and AI Call Recording, by month.</Hint>
              </div>
            )}
          </section>
        )}

        {connected && status?.root_folder_id && (
          <>
            <section className="stack" style={{ gap: 8 }}>
              <Label>Existing recordings</Label>
              <Checkbox
                id="bzd-migrate"
                checked={!!status.migrate_old}
                label="Copy existing recordings too"
                description="Every recording from before (Zoom, Callyzer, AI calls) is copied too, after the new ones. Off: only recordings from now on."
                onChange={(v) => (v ? setConfirm({ kind: 'migrate' }) : void save({ migrate: false }, 'Existing recordings won’t be copied (the ones already copied stay).'))}
              />
            </section>

            <section className="stack" style={{ gap: 8 }}>
              <Label>Remove BizDock’s copy once it’s in Drive</Label>
              <div className="bzd-radios">
                {CLEANUP.map((c) => (
                  <label key={c.value} className={cn('bzd-radio', status.cleanup === c.value && 'is-on')}>
                    <input
                      type="radio"
                      name="bzd-cleanup"
                      checked={status.cleanup === c.value}
                      disabled={busy === 'settings'}
                      onChange={() => (c.value === 'off' ? void save({ cleanup: 'off' }, 'BizDock keeps its own copy of every recording.') : setConfirm({ kind: 'cleanup', value: c.value }))}
                    />
                    <span>
                      <b>{c.label}</b>
                      <small>{c.hint}</small>
                    </span>
                  </label>
                ))}
              </div>
              <Hint>Only after Google has the file and its checksum matches BizDock’s copy, and after the client’s own Drive has it (when they connected one). Call recordings are always kept.</Hint>
            </section>
          </>
        )}

        {progress && progress.length > 0 && (
          <section className="stack" style={{ gap: 8 }}>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <Label>Copied so far</Label>
              <span className="muted small">
                {totals.done.toLocaleString('en-IN')} / {totals.files.toLocaleString('en-IN')} files · {gb(totals.bytesDone)} of {gb(totals.bytes)}
                {totals.freed > 0 ? ` · ${gb(totals.freed)} freed` : ''}
              </span>
            </div>
            <table className="table table-compact">
              <thead>
                <tr>
                  <th>Client</th>
                  <th>Folder</th>
                  <th style={{ textAlign: 'right' }}>Copied</th>
                  <th style={{ textAlign: 'right' }}>Size</th>
                </tr>
              </thead>
              <tbody>
                {progress.map((p) => (
                  <tr key={`${p.tenant_name}-${p.kind}`}>
                    <td>{p.tenant_name}</td>
                    <td>
                      {KIND_LABEL[p.kind]}
                      {p.failed > 0 && (
                        <div className="int-err small" title={p.last_error ?? ''}>
                          <CircleAlert size={12} /> {p.failed} couldn’t be copied{p.last_error ? `: ${p.last_error.slice(0, 80)}` : ''}
                        </div>
                      )}
                    </td>
                    <td style={{ textAlign: 'right' }} className="nowrap">
                      {p.done.toLocaleString('en-IN')} / {p.files.toLocaleString('en-IN')}
                      {p.waiting > 0 && <div className="muted small">{p.waiting.toLocaleString('en-IN')} waiting</div>}
                    </td>
                    <td style={{ textAlign: 'right' }} className="nowrap">
                      {gb(p.bytes_done)} / {gb(p.bytes)}
                      {p.cleaned > 0 && <div className="muted small">{gb(p.cleaned_bytes)} freed</div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <Hint>Copying runs every 2 minutes, new recordings first. Big Zoom files take a few runs each.</Hint>
          </section>
        )}
      </div>

      <ConfirmModal
        open={confirm?.kind === 'migrate'}
        icon={HardDrive}
        title="Copy every existing recording?"
        message="All recordings from before (Zoom meetings, Callyzer calls, AI calls) are copied into BizDock Drive, after the new ones. About 47 GB today; it runs in the background and can take several hours."
        confirmLabel="Copy existing"
        busy={busy === 'settings'}
        onCancel={() => setConfirm(null)}
        onConfirm={() => void save({ migrate: true }, 'Existing recordings are being copied into BizDock Drive (in the background).')}
      />
      <ConfirmModal
        open={confirm?.kind === 'cleanup'}
        icon={Trash2}
        danger
        title={confirm?.kind === 'cleanup' && confirm.value === 'all' ? 'Remove BizDock’s video and audio copies?' : 'Remove BizDock’s video copies?'}
        message={
          confirm?.kind === 'cleanup' && confirm.value === 'all'
            ? 'Once a meeting’s files are in BizDock Drive with a matching checksum, BizDock’s own video and audio copies are removed from BizDock’s storage. The recordings stay in BizDock Drive, but won’t play inside BizDock (or on share links) until the video player is built. This can’t be undone.'
            : 'Once a meeting’s video is in BizDock Drive with a matching checksum, BizDock’s own video copy is removed from BizDock’s storage. Recordings stay playable as audio in BizDock; the video is in BizDock Drive. This can’t be undone.'
        }
        confirmLabel="Turn on"
        busy={busy === 'settings'}
        onCancel={() => setConfirm(null)}
        onConfirm={() =>
          confirm?.kind === 'cleanup' &&
          void save({ cleanup: confirm.value }, confirm.value === 'all' ? 'BizDock’s video and audio copies will be removed once they’re safely in Drive.' : 'BizDock’s video copies will be removed once they’re safely in Drive.')
        }
      />
    </Drawer>
  )
}
