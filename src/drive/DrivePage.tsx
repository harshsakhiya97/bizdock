import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router'
import {
  ArrowDown,
  ArrowUp,
  Bookmark,
  BookmarkPlus,
  ChevronDown,
  ChevronsUpDown,
  CloudUpload,
  ChevronRight,
  Clock,
  Download,
  Eye,
  File,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileUp,
  FileVideo,
  FileAudio,
  Folder,
  FolderPlus,
  FolderUp,
  HardDrive,
  LayoutGrid,
  Search,
  List,
  Pencil,
  RotateCcw,
  Star,
  Trash2,
  X,
  Upload,
  Users,
} from 'lucide-react'
import { Act, Acts } from '@/components/Acts'
import { Button } from '@/components/Button'
import { Drawer } from '@/components/Drawer'
import { Flash } from '@/components/Flash'
import { Label, TextInput } from '@/components/Field'
import { ConfirmModal, Empty, Paged } from '@/components/ui'
import { SearchSelect } from '@/components/SearchSelect'
import { cn } from '@/lib/cn'
import { listBookmarks, removeBookmark, saveBookmark, type DBookmark, moveFiles, type Incoming, folderSizes, type FSize, FOLDER, driveAbout, fetchFile, listDrive, listDriveAccounts, newFolder, renameFile, restoreFile, starFile, trashFile, uploadFile, type DAccount, type DFile, type DView } from './api'

const VIEWS: { key: DView; label: string; icon: typeof HardDrive }[] = [
  { key: 'my', label: 'My Drive', icon: HardDrive },
  { key: 'shared', label: 'Shared with me', icon: Users },
  { key: 'recent', label: 'Recent', icon: Clock },
  { key: 'starred', label: 'Starred', icon: Star },
  { key: 'trash', label: 'Trash', icon: Trash2 },
]

const isFolder = (f: DFile) => f.mimeType === FOLDER
const iconOf = (f: DFile) =>
  isFolder(f)
    ? Folder
    : f.mimeType.startsWith('image/')
      ? FileImage
      : f.mimeType.startsWith('video/')
        ? FileVideo
        : f.mimeType.startsWith('audio/')
          ? FileAudio
          : /spreadsheet|excel|csv/.test(f.mimeType)
            ? FileSpreadsheet
            : /document|pdf|text|word|presentation/.test(f.mimeType)
              ? FileText
              : File
/** when a folder's size was counted: "just now", "5 min ago", "2 h ago", "3 d ago" */
const sizeAgo = (iso: string) => {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60_000)
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`
}
const size = (b?: string | number | null) => {
  const n = Number(b ?? 0)
  if (!n) return '—'
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`
  if (n < 1024 ** 3) return `${(n / 1024 / 1024).toFixed(1)} MB`
  // a big Drive (shared / Workspace storage) in TB
  if (n < 1024 ** 4) return `${(n / 1024 ** 3).toFixed(2)} GB`
  return `${(n / 1024 ** 4).toFixed(2)} TB`
}
const when = (iso?: string) => {
  if (!iso) return '—'
  const d = new Date(iso)
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' })
}
/** files the browser can show itself */
const viewable = (f: DFile) => /^(image|video|audio)\//.test(f.mimeType) || f.mimeType === 'application/pdf' || f.mimeType.startsWith('text/') || f.mimeType.startsWith('application/vnd.google-apps.')

/** a small ring: how full the Drive is (used part in the brand colour; amber from 75%, red from 90%), the % in the middle */
function StorageRing({ used, limit }: { used: number; limit: number }) {
  const pct = Math.min(100, Math.max(0, (used / limit) * 100))
  const r = 14
  const c = 2 * Math.PI * r
  const tone = pct >= 90 ? 'var(--danger)' : pct >= 75 ? '#f59e0b' : 'var(--brand)'
  return (
    <svg className="drive-ring" width="36" height="36" viewBox="0 0 36 36" role="img" aria-label={`${Math.round(pct)}% used, ${Math.round(100 - pct)}% free`}>
      <title>{`${Math.round(pct)}% used · ${Math.round(100 - pct)}% free`}</title>
      <circle cx="18" cy="18" r={r} fill="none" stroke="var(--surface-muted)" strokeWidth="4" />
      <circle cx="18" cy="18" r={r} fill="none" stroke={tone} strokeWidth="4" strokeLinecap="round" strokeDasharray={`${(pct / 100) * c} ${c}`} transform="rotate(-90 18 18)" />
      <text x="18" y="18" textAnchor="middle" dominantBaseline="central" fontSize="9" fontWeight="700" fill="currentColor">
        {Math.round(pct)}%
      </text>
    </svg>
  )
}

/** a dropped folder's files, each with its path (Folder/Sub/file.pdf) */
async function walk(entries: FileSystemEntry[], prefix = ''): Promise<{ file: File; path: string }[]> {
  const out: { file: File; path: string }[] = []
  for (const en of entries) {
    if (en.isFile) {
      const file = await new Promise<File>((ok, no) => (en as FileSystemFileEntry).file(ok, no))
      out.push({ file, path: `${prefix}${en.name}` })
    } else if (en.isDirectory) {
      const reader = (en as FileSystemDirectoryEntry).createReader()
      // a folder is read in batches until an empty one
      const kids: FileSystemEntry[] = []
      for (;;) {
        const batch = await new Promise<FileSystemEntry[]>((ok, no) => reader.readEntries(ok, no))
        if (!batch.length) break
        kids.push(...batch)
      }
      out.push(...(await walk(kids, `${prefix}${en.name}/`)))
    }
  }
  return out
}

/** Admin → Drive: BizDock Drive (System Connections → BizDock Drive), the same page as a client's Drive page */
export function DrivePage() {
  // admin → Drive: BizDock Drive (BizDock's owners may do everything; no workspace)
  const tenant = { id: 'bizdock' }
  const may = (_a: 'add' | 'edit' | 'delete') => true
  const [params, setParams] = useSearchParams()
  const view = (params.get('view') as DView) || 'my'
  const folder = params.get('folder')
  // the connected Drives (System Connections → Google Drive); ?drive= picks one, else the first
  const [accounts, setAccounts] = useState<DAccount[] | null>(null)
  const driveId = params.get('drive') || accounts?.[0]?.id || null
  const [q, setQ] = useState('')
  const [search, setSearch] = useState('')
  const [files, setFiles] = useState<DFile[] | null>(null)
  const [path, setPath] = useState<{ id: string; name: string }[]>([])
  const [about, setAbout] = useState<{ email: string; used: number; limit: number | null } | null>(null)
  const [notice, setNotice] = useState<{ ok?: string; error?: string; notConnected?: boolean }>({})
  const [grid, setGrid] = useState(() => {
    try {
      return localStorage.getItem('drive-view') === 'grid'
    } catch {
      return false
    }
  })
  const [busy, setBusy] = useState<string | null>(null)
  const [naming, setNaming] = useState<{ kind: 'folder' } | { kind: 'rename'; file: DFile } | null>(null)
  const [name, setName] = useState('')
  const [trashing, setTrashing] = useState<DFile | null>(null)
  const [uploads, setUploads] = useState<{ name: string; pct: number; error?: string }[]>([])
  const [drag, setDrag] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const folderInput = useRef<HTMLInputElement>(null)
  const [menu, setMenu] = useState(false)
  // drag and drop inside Drive: the ticked items (or the one dragged) onto a folder / a folder in the path
  const [sel, setSel] = useState<Set<string>>(new Set())
  const [moving, setMoving] = useState<string[] | null>(null)
  const [over, setOver] = useState<string | null>(null)
  // folder sizes (Drive doesn't keep them: BizDock counts and keeps them, shown at once; new ones counted a few at a time)
  const [fsizes, setFsizes] = useState<Record<string, FSize | 'loading'>>({})
  // folders the page just uploaded into: counted again on the next look
  const changedRef = useRef<string[]>([])
  // sorting (every column, across all pages; folders stay first, like Google Drive), remembered in this browser
  type SortKey = 'name' | 'owner' | 'date' | 'size'
  const [sort, setSort] = useState<{ key: SortKey; dir: 'asc' | 'desc' } | null>(() => {
    try {
      return JSON.parse(localStorage.getItem('drive-sort') ?? 'null')
    } catch {
      return null
    }
  })
  const sortBy = (key: SortKey) => {
    // 1st click: the usual way (A→Z, or newest / biggest first), 2nd: the other way, 3rd: back to Drive's own order
    const first = key === 'date' || key === 'size' ? ('desc' as const) : ('asc' as const)
    const next = sort?.key !== key ? { key, dir: first } : sort.dir === first ? { key, dir: first === 'asc' ? ('desc' as const) : ('asc' as const) } : null
    setSort(next)
    try {
      localStorage.setItem('drive-sort', JSON.stringify(next))
    } catch {
      // only remembered in this browser
    }
  }
  // Drive → Bookmarks bar: this person's saved places
  const [bookmarks, setBookmarks] = useState<DBookmark[]>([])
  const [marking, setMarking] = useState<{ id?: string; name: string; path: string } | null>(null)
  const [unmarking, setUnmarking] = useState<DBookmark | null>(null)
  const loadBookmarks = useCallback(() => {
    listBookmarks(tenant.id).then(setBookmarks, () => setBookmarks([]))
  }, [tenant.id])
  useEffect(() => loadBookmarks(), [loadBookmarks])

  // search after a short pause
  useEffect(() => {
    const t = window.setTimeout(() => setSearch(q.trim()), 400)
    return () => window.clearTimeout(t)
  }, [q])

  useEffect(() => {
    listDriveAccounts(tenant.id).then(setAccounts, (e: Error & { notConnected?: boolean }) => {
      setAccounts([])
      setNotice({ error: e.message, notConnected: e.notConnected })
    })
  }, [tenant.id])

  // Zoom recordings being saved here (refreshed quietly every 20 s while any are on their way)
  const [incoming, setIncoming] = useState<Incoming>({ folders: [], files: [] })
  const [loadNo, setLoadNo] = useState(0)
  const load = useCallback((quiet = false) => {
    if (!accounts) return
    if (!accounts.length) {
      setFiles([])
      setNotice({ error: 'BizDock Drive isn’t connected: System Connections → BizDock Drive → Connect Google Drive.', notConnected: true })
      return
    }
    if (!quiet) setFiles(null)
    listDrive(tenant.id, driveId, view, folder, search).then(
      (d) => {
        setFiles(d.files)
        setPath(d.path)
        setIncoming(d.incoming ?? { folders: [], files: [] })
        if (!quiet) setLoadNo((n) => n + 1)
        setNotice((n) => (n.notConnected ? {} : n))
      },
      (e: Error & { notConnected?: boolean }) => {
        if (quiet) return
        setFiles([])
        setNotice({ error: e.message, notConnected: e.notConnected })
      },
    )
  }, [tenant.id, accounts, driveId, view, folder, search])
  useEffect(() => load(), [load])
  const busyHere = incoming.folders.length > 0
  useEffect(() => {
    if (!busyHere) return
    const t = window.setInterval(() => load(true), 20_000)
    return () => window.clearInterval(t)
  }, [busyHere, load])
  const isIncoming = (f: DFile) => isFolder(f) && incoming.folders.includes(f.id)
  useEffect(() => {
    if (!files) return
    setFsizes({})
    const ids = files.filter((f) => isFolder(f) && view !== 'trash').map((f) => f.id)
    if (!ids.length) return
    let stop = false
    setFsizes(Object.fromEntries(ids.map((i) => [i, 'loading' as const])))
    void (async () => {
      let busy: string[] = []
      for (let i = 0; i < ids.length && !stop; i += 10) {
        const part = ids.slice(i, i + 10)
        const got = await folderSizes(tenant.id, driveId, part).catch(() => ({}) as Record<string, FSize>)
        if (!stop) setFsizes((s) => ({ ...s, ...Object.fromEntries(part.map((p) => [p, got[p] ?? { bytes: 0, files: 0, folders: 0, partial: true }])) }))
        busy = busy.concat(part.filter((p) => got[p]?.partial || got[p]?.counting))
      }
      // still being counted (in the background): looked at again every 30 s for a while
      for (let round = 0; round < 20 && busy.length && !stop; round++) {
        await new Promise((r) => window.setTimeout(r, 30_000))
        if (stop) break
        const got = await folderSizes(tenant.id, driveId, busy.slice(0, 50)).catch(() => ({}) as Record<string, FSize>)
        if (!stop) setFsizes((s) => ({ ...s, ...Object.fromEntries(Object.entries(got)) }))
        busy = busy.filter((p) => got[p]?.partial || got[p]?.counting)
      }
    })()
    return () => {
      stop = true
    }
  }, [loadNo, tenant.id, driveId, view])
  // the open folder's own size (right end of the path row)
  const [here, setHere] = useState<FSize | 'loading' | null>(null)
  useEffect(() => {
    setHere(null)
    if (!folder || search || view === 'trash' || !accounts?.length) return
    let stop = false
    setHere('loading')
    const changed = changedRef.current
    changedRef.current = []
    void (async () => {
      let got = await folderSizes(tenant.id, driveId, [folder], changed).catch(() => null)
      if (stop) return
      setHere(got?.[folder] ?? null)
      // still being counted: looked at again every 30 s for a while
      for (let round = 0; round < 20 && got?.[folder] && (got[folder].partial || got[folder].counting); round++) {
        await new Promise((r) => window.setTimeout(r, 30_000))
        if (stop) return
        got = await folderSizes(tenant.id, driveId, [folder]).catch(() => got)
        if (!stop && got?.[folder]) setHere(got[folder])
      }
    })()
    return () => {
      stop = true
    }
  }, [tenant.id, driveId, folder, search, view, accounts, loadNo])
  const plural = (n: number, w: string) => `${n.toLocaleString('en-IN')} ${w}${n === 1 ? '' : 's'}`
  /** "3 folders · 32 files": only what is straight inside the folder */
  const counts = (s: FSize) => [s.folders ? plural(s.folders, 'folder') : '', plural(s.files, 'file')].filter(Boolean).join(' · ')
  const countsOf = (f: DFile) => {
    const s = fsizes[f.id]
    return s && s !== 'loading' && (s.files || s.folders) ? counts(s) : ''
  }
  const folderSize = (f: DFile) => {
    const s = fsizes[f.id]
    if (!s) return '—'
    if (s === 'loading') return '…'
    if (!s.files && !s.folders) return s.partial ? '—' : 'Empty'
    return `${s.partial ? 'over ' : ''}${size(s.bytes)}`
  }
  const dateOf = (f: DFile) => (view === 'recent' ? f.viewedByMeTime : view === 'trash' && !folder ? (f.trashedTime ?? f.modifiedTime) : f.modifiedTime)
  const shown = useMemo(() => {
    if (!files || !sort) return files
    const ownerOf = (f: DFile) => (f.ownedByMe ? 'me' : (f.owners?.[0]?.displayName ?? ''))
    const bytesOf = (f: DFile) => {
      if (!isFolder(f)) return Number(f.size ?? -1)
      const z = fsizes[f.id]
      return z && z !== 'loading' ? z.bytes : -1
    }
    const by = (a: DFile, b: DFile) =>
      sort.key === 'name'
        ? a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
        : sort.key === 'owner'
          ? ownerOf(a).localeCompare(ownerOf(b), undefined, { sensitivity: 'base' }) || a.name.localeCompare(b.name, undefined, { numeric: true })
          : sort.key === 'date'
            ? new Date(dateOf(a) ?? 0).getTime() - new Date(dateOf(b) ?? 0).getTime()
            : bytesOf(a) - bytesOf(b)
    return [...files].sort((a, b) => Number(isFolder(b)) - Number(isFolder(a)) || (sort.dir === 'asc' ? by(a, b) : by(b, a)))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [files, sort, fsizes, view, folder])
  useEffect(() => {
    setAbout(null)
    if (driveId) driveAbout(tenant.id, driveId).then(setAbout, () => setAbout(null))
  }, [tenant.id, driveId])

  const go = (v: DView, f: string | null = null, d: string | null = driveId) => {
    setQ('')
    setSearch('')
    const p: Record<string, string> = {}
    if (d && accounts && accounts.length > 1) p.drive = d
    if (v !== 'my') p.view = v
    if (f) p.folder = f
    setParams(p)
  }
  const setLayout = (g: boolean) => {
    setGrid(g)
    try {
      localStorage.setItem('drive-view', g ? 'grid' : 'list')
    } catch {
      // only remembered in this browser
    }
  }

  async function open(f: DFile, save = false) {
    if (isFolder(f)) return go(view === 'trash' ? 'trash' : view === 'shared' || view === 'starred' || view === 'recent' ? view : 'my', f.id)
    // View: the file itself in Google Drive (its preview / Docs / Sheets), in a new tab
    if (!save && f.webViewLink) {
      window.open(f.webViewLink, '_blank', 'noopener')
      return
    }
    // a new tab straight from the click (so the browser doesn't block it), filled when the file is here
    const tab = !save && viewable(f) ? window.open('about:blank', '_blank') : null
    setBusy(f.id)
    try {
      const { blob, name: n } = await fetchFile(tenant.id, driveId, f.id)
      const url = URL.createObjectURL(blob)
      if (tab) tab.location.href = url
      else {
        const a = document.createElement('a')
        a.href = url
        a.download = n
        a.click()
      }
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
    } catch (e) {
      tab?.close()
      setNotice({ error: (e as Error).message })
    } finally {
      setBusy(null)
    }
  }

  useEffect(() => setSel(new Set()), [driveId, view, folder, search])
  const tick = (id: string) =>
    setSel((s) => {
      const n = new Set(s)
      if (n.has(id)) n.delete(id)
      else n.add(id)
      return n
    })
  const canMove = may('edit') && view !== 'trash' && !!accounts?.length
  const DT = 'application/x-bizdock-drive'
  const isOurs = (e: React.DragEvent) => Array.from(e.dataTransfer.types).includes(DT)
  const isFiles = (e: React.DragEvent) => Array.from(e.dataTransfer.types).includes('Files')
  /** a row / tile / path folder that takes drops: our items move there, files from the computer upload there */
  const dropOn = (to: string | null, label: string) => ({
    onDragOver: (e: React.DragEvent) => {
      if (!(isOurs(e) && canMove) && !(isFiles(e) && may('add'))) return
      if (isOurs(e) && moving?.includes(to ?? 'root')) return
      e.preventDefault()
      e.stopPropagation()
      e.dataTransfer.dropEffect = isOurs(e) ? 'move' : 'copy'
      setOver(to ?? 'root')
    },
    onDragLeave: () => setOver((o) => (o === (to ?? 'root') ? null : o)),
    onDrop: (e: React.DragEvent) => {
      if (!(isOurs(e) && canMove) && !(isFiles(e) && may('add'))) return
      e.preventDefault()
      e.stopPropagation()
      setOver(null)
      setDrag(false)
      if (isOurs(e)) {
        const ids = (JSON.parse(e.dataTransfer.getData(DT) || '[]') as string[]).filter((x) => x !== to)
        if (ids.length) void move(ids, to, label)
        return
      }
      const entries = Array.from(e.dataTransfer.items ?? [])
        .map((it) => (it.kind === 'file' ? it.webkitGetAsEntry?.() : null))
        .filter(Boolean) as FileSystemEntry[]
      if (!entries.some((en) => en.isDirectory)) return void upload(e.dataTransfer.files, to)
      void walk(entries).then((l) => upload(l, to))
    },
  })
  /** a row / tile you can pick up: the ticked ones when it is ticked, else just it */
  const dragOf = (f: DFile) =>
    canMove
      ? {
          draggable: true,
          onDragStart: (e: React.DragEvent) => {
            const ids = sel.has(f.id) ? [...sel] : [f.id]
            e.dataTransfer.setData(DT, JSON.stringify(ids))
            e.dataTransfer.effectAllowed = 'move'
            setMoving(ids)
          },
          onDragEnd: () => {
            setMoving(null)
            setOver(null)
          },
        }
      : {}
  async function move(ids: string[], to: string | null, label: string) {
    setBusy('move')
    try {
      const r = await moveFiles(tenant.id, driveId, ids, to)
      setNotice(
        r.failed
          ? { error: `${r.moved} moved to ${label}; ${r.failed} couldn’t be moved (you may not have edit access to them).` }
          : { ok: `${r.moved} item${r.moved === 1 ? '' : 's'} moved to ${label}.` },
      )
      setSel(new Set())
      load()
    } catch (e) {
      setNotice({ error: (e as Error).message })
    } finally {
      setBusy(null)
      setMoving(null)
    }
  }

  async function act(f: DFile, what: 'star' | 'restore') {
    setBusy(f.id)
    try {
      if (what === 'star') await starFile(tenant.id, driveId, f.id, !f.starred)
      else await restoreFile(tenant.id, driveId, f.id)
      setNotice(what === 'restore' ? { ok: `${f.name} is back in its folder.` } : {})
      load()
    } catch (e) {
      setNotice({ error: (e as Error).message })
    } finally {
      setBusy(null)
    }
  }

  async function saveName(e: FormEvent) {
    e.preventDefault()
    if (!naming || !name.trim()) return
    setBusy('naming')
    try {
      if (naming.kind === 'folder') await newFolder(tenant.id, driveId, view === 'my' || folder ? folder : null, name.trim())
      else await renameFile(tenant.id, driveId, naming.file.id, name.trim())
      setNotice({ ok: naming.kind === 'folder' ? `Folder “${name.trim()}” made.` : 'Renamed.' })
      setNaming(null)
      load()
    } catch (err) {
      setNotice({ error: (err as Error).message })
    } finally {
      setBusy(null)
    }
  }

  /**
   * files (and whole folders: each file with its path inside the picked / dropped folder) into the open folder;
   * the folders are made in Drive first, in the same shape
   */
  async function upload(list: FileList | File[] | { file: File; path: string }[], into?: string | null) {
    const all: { file: File; path: string }[] = Array.from(list as ArrayLike<File | { file: File; path: string }>).map((x) => {
      if ('file' in x && 'path' in x) return x as { file: File; path: string }
      const f = x as File & { webkitRelativePath?: string }
      return { file: f, path: f.webkitRelativePath || f.name }
    })
    if (!all.length) return
    const parent = into !== undefined ? into : view === 'my' || folder ? folder : null
    setUploads(all.map((x) => ({ name: x.path, pct: 0 })))
    // the folders of a folder upload, made once each
    const made = new Map<string, string | null>([['', parent]])
    const folderFor = async (path: string): Promise<string | null> => {
      const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
      if (made.has(dir)) return made.get(dir) ?? null
      const up = await folderFor(dir)
      const f = await newFolder(tenant.id, driveId, up, dir.slice(dir.lastIndexOf('/') + 1))
      made.set(dir, f.id)
      return f.id
    }
    let ok = 0
    for (const [i, { file: f, path }] of all.entries()) {
      try {
        const into = await folderFor(path)
        await uploadFile(tenant.id, driveId, into, f, (pct) => setUploads((u) => u.map((x, j) => (j === i ? { ...x, pct } : x))))
        setUploads((u) => u.map((x, j) => (j === i ? { ...x, pct: 100 } : x)))
        ok++
      } catch (e) {
        setUploads((u) => u.map((x, j) => (j === i ? { ...x, error: (e as Error).message } : x)))
      }
    }
    const dirs = made.size - 1
    // the folder it went into is counted again (with the folders above it)
    if (ok && parent) changedRef.current = [parent]
    if (ok) setNotice({ ok: `${ok} file${ok === 1 ? '' : 's'}${dirs ? ` in ${dirs} folder${dirs === 1 ? '' : 's'}` : ''} uploaded${parent ? '' : ' to My Drive'}.` })
    window.setTimeout(() => setUploads((u) => u.filter((x) => x.error)), 2500)
    load()
  }

  const canUpload = may('add') && view !== 'trash' && !(view !== 'my' && !folder) && !search
  const title = search ? `Search: “${search}”` : VIEWS.find((v) => v.key === view)?.label ?? 'My Drive'

  const rowActs = (f: DFile) => (
    <Acts>
      {view === 'trash' ? (
        may('edit') && <Act icon={RotateCcw} label="Restore" disabled={busy === f.id} onClick={() => void act(f, 'restore')} />
      ) : (
        <>
          {!isFolder(f) && (f.webViewLink || viewable(f)) && <Act icon={Eye} label="Open in Google Drive" spin={busy === f.id} disabled={!!busy} onClick={() => void open(f)} />}
          {!isFolder(f) && <Act icon={Download} label="Download" disabled={!!busy} onClick={() => void open(f, true)} />}
          {may('edit') && <Act icon={Star} label={f.starred ? 'Remove star' : 'Star'} disabled={busy === f.id} onClick={() => void act(f, 'star')} />}
          {may('edit') && (
            <Act
              icon={Pencil}
              label="Rename"
              onClick={() => {
                setName(f.name)
                setNaming({ kind: 'rename', file: f })
              }}
            />
          )}
          {may('delete') && <Act icon={Trash2} label="Move to trash" tone="danger" onClick={() => setTrashing(f)} />}
        </>
      )}
    </Acts>
  )

  const canPage = !!accounts?.length
  return (
    <div
      className={cn('drive', drag && 'is-drop')}
      onDragOver={(e) => {
        if (!canUpload || !canPage || !isFiles(e)) return
        e.preventDefault()
        setDrag(true)
      }}
      onDragLeave={() => setDrag(false)}
      onDrop={(e) => {
        if (!canUpload || !canPage || !isFiles(e)) return
        e.preventDefault()
        setDrag(false)
        // a dropped folder: walk it, keeping each file's path
        const entries = Array.from(e.dataTransfer.items ?? [])
          .map((it) => (it.kind === 'file' ? it.webkitGetAsEntry?.() : null))
          .filter(Boolean) as FileSystemEntry[]
        if (!entries.some((en) => en.isDirectory)) return void upload(e.dataTransfer.files)
        void walk(entries).then(upload)
      }}
    >
      <Flash msg={notice.ok} dep={notice} />
      {/* like Email: the search on top, the main buttons beside it */}
      <div className="drive-top">
        <div className="drive-search card">
          <Search size={18} />
          <input type="search" placeholder="Search in Drive" value={q} onChange={(e) => setQ(e.target.value)} disabled={!canPage} />
        </div>
        {canUpload && canPage && (
          <Button
            variant="outline"
            onClick={() => {
              setName('')
              setNaming({ kind: 'folder' })
            }}
          >
            <FolderPlus size={15} /> New folder
          </Button>
        )}
        {canUpload && canPage && (
          <div className="drive-upload-btn">
            <Button onClick={() => setMenu((m) => !m)}>
              <Upload size={15} /> Upload <ChevronDown size={14} />
            </Button>
            {menu && (
              <>
                <div className="drive-menu-back" onClick={() => setMenu(false)} />
                <div className="drive-menu card">
                  <button
                    type="button"
                    onClick={() => {
                      setMenu(false)
                      input.current?.click()
                    }}
                  >
                    <FileUp size={15} /> Upload files
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMenu(false)
                      folderInput.current?.click()
                    }}
                  >
                    <FolderUp size={15} /> Upload folder
                  </button>
                </div>
              </>
            )}
          </div>
        )}
        <input
          ref={folderInput}
          type="file"
          multiple
          hidden
          {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
          onChange={(e) => {
            if (e.target.files) void upload(e.target.files)
            e.target.value = ''
          }}
        />
        <input
          ref={input}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            if (e.target.files) void upload(e.target.files)
            e.target.value = ''
          }}
        />
      </div>

      <section className="drive-main card">
        <div className="drive-bar">
          <div className="drive-bar-left">
            {accounts && accounts.length > 0 && (
              <SearchSelect
                className="drive-account"
                value={driveId}
                searchPlaceholder="Search Drives…"
                options={accounts.map((a) => ({
                  value: a.id,
                  label: a.email && a.email !== a.label ? `${a.label} (${a.email})` : a.label,
                  group: a.personal ? 'My own (private)' : 'Business',
                }))}
                onChange={(v) => v && go('my', null, v)}
              />
            )}
            <div className="drive-chips">
              {VIEWS.map((v) => (
                <button key={v.key} type="button" className={cn('drive-chip', view === v.key && !search && 'is-active')} onClick={() => go(v.key)}>
                  <v.icon size={15} /> {v.label}
                </button>
              ))}
            </div>
          </div>
          <div className="row" style={{ gap: 10 }}>
            {about && (
              <span
                className={cn('drive-storage small', !!about.limit && about.used / about.limit >= 0.9 && 'is-full')}
                title={about.limit && about.used / about.limit >= 0.9 ? `${about.email} · almost full: free up space or buy more storage in Google` : about.email}
              >
                {about.limit ? (
                  <>
                    <StorageRing used={about.used} limit={about.limit} />
                    <span>
                      <b>{size(about.used)}</b> <span className="drive-storage-of">of {size(about.limit)} used</span>
                    </span>
                    {about.used / about.limit >= 0.9 && <span className="badge badge-danger">Almost full</span>}
                  </>
                ) : (
                  <span className="muted">{size(about.used)} used · no storage limit</span>
                )}
              </span>
            )}
            <div className="seg">
              <button type="button" className={cn(!grid && 'is-active')} title="List" aria-label="List" onClick={() => setLayout(false)}>
                <List size={15} />
              </button>
              <button type="button" className={cn(grid && 'is-active')} title="Grid" aria-label="Grid" onClick={() => setLayout(true)}>
                <LayoutGrid size={15} />
              </button>
            </div>
          </div>
        </div>

        {accounts && accounts.length > 0 && (bookmarks.length > 0 || !search) && (
          <div className="drive-marks">
            <Bookmark size={15} className="muted" />
            {bookmarks.length === 0 && <span className="muted small">No bookmarks yet: open a folder and press Bookmark.</span>}
            {bookmarks.map((b) => {
              const at = (b.drive_id ?? null) === (driveId ?? null) && b.view === view && (b.folder_id ?? null) === (folder ?? null) && !search
              const gone = !!b.drive_id && !accounts.some((a) => a.id === b.drive_id)
              return (
                <span key={b.id} className={cn('drive-mark', at && 'is-active', gone && 'is-gone')} title={gone ? `${b.path ?? ''} (that Google Drive isn’t connected any more)` : (b.path ?? b.name)}>
                  <button type="button" className="drive-mark-go" disabled={gone} onClick={() => go(b.view, b.folder_id, b.drive_id ?? driveId)}>
                    {b.name}
                  </button>
                  <button type="button" className="drive-mark-act" title="Rename bookmark" onClick={() => setMarking({ id: b.id, name: b.name, path: b.path ?? '' })}>
                    <Pencil size={11} />
                  </button>
                  <button type="button" className="drive-mark-act" title="Remove bookmark" onClick={() => setUnmarking(b)}>
                    <X size={12} />
                  </button>
                </span>
              )
            })}
            {!search && (
              <button
                type="button"
                className="link-btn small drive-mark-add"
                onClick={() => {
                  const acc = accounts.find((a) => a.id === driveId)
                  const where = [VIEWS.find((v) => v.key === view)?.label ?? 'My Drive', ...path.map((p) => p.name)].join(' › ')
                  setMarking({ name: path.length ? path[path.length - 1].name : (VIEWS.find((v) => v.key === view)?.label ?? 'My Drive'), path: `${acc ? (acc.email || acc.label) + ' · ' : ''}${where}` })
                }}
              >
                <BookmarkPlus size={14} /> Bookmark this {folder ? 'folder' : 'view'}
              </button>
            )}
          </div>
        )}

        {(folder || search) && (
          <div className="drive-crumbs drive-crumbs-row">
            <button
              type="button"
              className={cn('link-btn', over === 'root' && 'is-drop-target')}
              onClick={() => go(view)}
              {...(view === 'my' && !search ? dropOn(null, 'My Drive') : {})}
            >
              {search ? 'Search' : title}
            </button>
            {search && (
              <span className="drive-crumb">
                <ChevronRight size={14} /> “{search}”
              </span>
            )}
            {!search &&
              path.map((p) => (
                <span key={p.id} className="drive-crumb">
                  <ChevronRight size={14} />
                  <button
                    type="button"
                    className={cn('link-btn', over === p.id && 'is-drop-target')}
                    onClick={() => go(view, p.id)}
                    {...(p.id !== folder ? dropOn(p.id, p.name) : {})}
                  >
                    {p.name}
                  </button>
                </span>
              ))}
            {here && (
              <span className="drive-here-size" title={here === 'loading' ? undefined : 'Folders and files straight inside this folder; the size counts its subfolders too'}>
                {here === 'loading'
                  ? 'Counting size…'
                  : here.files || here.folders
                    ? `${here.partial ? 'Over ' : ''}${size(here.bytes)} · ${counts(here)}${here.partial ? ' · still counting' : here.counted_at ? ` · counted ${sizeAgo(here.counted_at)}` : ''}`
                    : here.partial
                      ? 'Counting size…'
                      : 'Empty folder'}
              </span>
            )}
          </div>
        )}

        {incoming.files.length > 0 && (
          <div className="drive-uploads">
            <div className="small row" style={{ gap: 6, marginBottom: 6 }}>
              <CloudUpload size={15} className="pulse" />
              <b>Saving from Zoom: {incoming.files.length} file{incoming.files.length === 1 ? '' : 's'} still on the way</b>
              <span className="muted">(they appear here as each one finishes)</span>
            </div>
            {incoming.files.map((u) => {
              const pct = u.size ? Math.min(99, Math.round((u.done / u.size) * 100)) : 0
              return (
                <div key={u.name} className="drive-upload">
                  <span className="drive-upload-name">{u.name}</span>
                  <span className="muted small">{u.status === 'error' ? 'Failed' : u.status === 'waiting' ? 'Waiting' : `${pct}%`}</span>
                  <div className="drive-quota-bar">
                    <span style={{ width: `${pct}%` }} />
                  </div>
                </div>
              )
            })}
          </div>
        )}

        {sel.size > 0 && (
          <div className="drive-selbar">
            <b>{sel.size} selected</b>
            <span className="muted small">Drag them onto a folder (or a folder in the path above) to move them.</span>
            <button type="button" className="link-btn" onClick={() => setSel(new Set())}>
              Clear
            </button>
          </div>
        )}

        {uploads.length > 0 && (
          <div className="drive-uploads">
            {uploads.map((u, i) => (
              <div key={i} className="drive-upload">
                <span className="drive-upload-name">{u.name}</span>
                {u.error ? <span className="err-text small">{u.error}</span> : <span className="muted small">{u.pct}%</span>}
                <div className="drive-quota-bar">
                  <span style={{ width: `${u.pct}%` }} />
                </div>
              </div>
            ))}
          </div>
        )}

        {notice.error && (
          <div className="alert alert-error" style={{ margin: 12 }}>
            {notice.error}{' '}
            {notice.notConnected && (
              <Link to="/connections" className="link-btn">
                Open System Connections
              </Link>
            )}
          </div>
        )}

        {!files ? (
          <div className="empty">Loading…</div>
        ) : !files.length ? (
          !notice.error && (
            <Empty icon={view === 'trash' ? Trash2 : Folder}>
              {search ? 'Nothing matches.' : view === 'trash' ? 'Trash is empty.' : canUpload ? 'Nothing here yet. Upload files or drop them here.' : 'Nothing here yet.'}
            </Empty>
          )
        ) : (
          <Paged rows={shown ?? []} reset={`${view}|${folder}|${search}|${sort?.key ?? ''}${sort?.dir ?? ''}`}>
            {(rows) =>
              grid ? (
                <div className="drive-grid">
                  {rows.map((f) => {
                    const Icon = iconOf(f)
                    return (
                      <div
                        key={f.id}
                        className={cn('drive-tile', sel.has(f.id) && 'is-picked', moving?.includes(f.id) && 'is-moving', over === f.id && 'is-drop-target')}
                        onDoubleClick={() => void open(f)}
                        {...dragOf(f)}
                        {...(isFolder(f) ? dropOn(f.id, f.name) : {})}
                      >
                        {canMove && (
                          <input type="checkbox" className="drive-tick" checked={sel.has(f.id)} onChange={() => tick(f.id)} aria-label={`Select ${f.name}`} />
                        )}
                        <button type="button" className="drive-thumb" onClick={() => void open(f)} title={isFolder(f) ? 'Open folder' : 'Open'}>
                          {f.thumbnailLink && !isFolder(f) ? <img src={f.thumbnailLink} alt="" referrerPolicy="no-referrer" loading="lazy" /> : <Icon size={34} />}
                        </button>
                        {isIncoming(f) && (
                          <span className="drive-incoming drive-incoming-tile" title="BizDock is saving a Zoom recording into this folder">
                            <CloudUpload size={13} className="pulse" /> Uploading
                          </span>
                        )}
                        <div className="drive-tile-name" title={f.name}>
                          {f.starred && <Star size={12} className="drive-star" />} {f.name}
                        </div>
                        {isFolder(f) && <div className="drive-counts drive-tile-counts">{countsOf(f) || '\u00a0'}</div>}
                        <div className="drive-tile-foot">
                          <span className="muted small">{isFolder(f) ? `Folder · ${folderSize(f)}` : size(f.size)}</span>
                          {rowActs(f)}
                        </div>
                      </div>
                    )
                  })}
                </div>
              ) : (
                <div className="table-wrap">
                  <table className="table">
                    <thead>
                      <tr>
                        {canMove && (
                          <th className="drive-tick-col">
                            <input
                              type="checkbox"
                              aria-label="Select all"
                              checked={rows.length > 0 && rows.every((f) => sel.has(f.id))}
                              onChange={(e) => setSel(e.target.checked ? new Set([...sel, ...rows.map((f) => f.id)]) : new Set([...sel].filter((x) => !rows.some((f) => f.id === x))))}
                            />
                          </th>
                        )}
                        {(
                          [
                            ['name', 'Name', ''],
                            ['owner', 'Owner', ''],
                            ['date', view === 'recent' ? 'Opened' : view === 'trash' && !folder ? 'Trashed' : 'Modified', ''],
                            ['size', 'Size', 'num'],
                          ] as const
                        ).map(([k, label, cls]) => (
                          <th key={k} className={cls}>
                            <button type="button" className={cn('drive-sort', sort?.key === k && 'is-active')} onClick={() => sortBy(k)} title={
                                sort?.key === k
                                  ? (sort.dir === (k === 'date' || k === 'size' ? 'desc' : 'asc') ? 'Click to sort the other way' : 'Click to go back to Drive’s order')
                                  : `Sort by ${label.toLowerCase()}`
                              }>
                              {label}
                              {sort?.key === k ? sort.dir === 'asc' ? <ArrowUp size={13} /> : <ArrowDown size={13} /> : <ChevronsUpDown size={13} className="drive-sort-idle" />}
                            </button>
                          </th>
                        ))}
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((f) => {
                        const Icon = iconOf(f)
                        return (
                          <tr
                            key={f.id}
                            className={cn(isFolder(f) && 'is-clickable', sel.has(f.id) && 'is-picked', moving?.includes(f.id) && 'is-moving', over === f.id && 'is-drop-target')}
                            onClick={isFolder(f) ? () => void open(f) : undefined}
                            {...dragOf(f)}
                            {...(isFolder(f) ? dropOn(f.id, f.name) : {})}
                          >
                            {canMove && (
                              <td className="drive-tick-col" onClick={(e) => e.stopPropagation()}>
                                <input type="checkbox" checked={sel.has(f.id)} onChange={() => tick(f.id)} aria-label={`Select ${f.name}`} />
                              </td>
                            )}
                            <td>
                              <span className="drive-name">
                                <Icon size={17} className={isFolder(f) ? 'drive-folder-icon' : 'drive-file-icon'} />
                                <span title={f.name}>{f.name}</span>
                                {f.starred && <Star size={12} className="drive-star" />}
                                {isIncoming(f) && (
                                  <span className="drive-incoming" title="BizDock is saving a Zoom recording into this folder">
                                    <CloudUpload size={13} className="pulse" /> Uploading
                                  </span>
                                )}
                              </span>
                            </td>
                            <td className="muted">{f.ownedByMe ? 'me' : (f.owners?.[0]?.displayName ?? '—')}</td>
                            <td className="nowrap muted">{when(dateOf(f))}</td>
                            <td
                              className="num muted nowrap"
                              title={
                                isFolder(f) && typeof fsizes[f.id] === 'object'
                                  ? `${counts(fsizes[f.id] as FSize)}${(fsizes[f.id] as FSize).partial ? ' · still counting' : (fsizes[f.id] as FSize).counted_at ? ` · counted ${sizeAgo((fsizes[f.id] as FSize).counted_at!)}` : ''}`
                                  : undefined
                              }
                            >
                              {isFolder(f) ? folderSize(f) : size(f.size)}
                              {isFolder(f) && countsOf(f) && <div className="drive-counts">{countsOf(f)}</div>}
                            </td>
                            <td>{rowActs(f)}</td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              )
            }
          </Paged>
        )}
      </section>

      <Drawer
        open={!!naming}
        onClose={() => setNaming(null)}
        title={naming?.kind === 'rename' ? 'Rename' : 'New folder'}
        width={480}
        footer={
          <>
            <Button variant="outline" onClick={() => setNaming(null)}>
              Cancel
            </Button>
            <div className="foot-end">
              <Button type="submit" form="drive-name" disabled={busy === 'naming' || !name.trim()}>
                {busy === 'naming' ? 'Saving…' : naming?.kind === 'rename' ? 'Rename' : 'Make folder'}
              </Button>
            </div>
          </>
        }
      >
        <form id="drive-name" onSubmit={saveName} className="form-grid">
          <div className="span-2">
            <Label htmlFor="drive-name-in" required>
              {naming?.kind === 'rename' ? 'New name' : 'Folder name'}
            </Label>
            <TextInput id="drive-name-in" autoFocus value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          {naming?.kind === 'folder' && (
            <p className="muted small span-2">
              In: {path.length ? path[path.length - 1].name : 'My Drive'}
            </p>
          )}
        </form>
      </Drawer>

      <Drawer
        open={!!marking}
        onClose={() => setMarking(null)}
        title={marking?.id ? 'Rename bookmark' : 'Add bookmark'}
        width={480}
        footer={
          <>
            <Button variant="outline" onClick={() => setMarking(null)}>
              Cancel
            </Button>
            <div className="foot-end">
              <Button type="submit" form="drive-mark" disabled={busy === 'marking' || !marking?.name.trim()}>
                {busy === 'marking' ? 'Saving…' : marking?.id ? 'Save' : 'Add bookmark'}
              </Button>
            </div>
          </>
        }
      >
        <form
          id="drive-mark"
          className="form-grid"
          onSubmit={async (e) => {
            e.preventDefault()
            if (!marking?.name.trim()) return
            setBusy('marking')
            try {
              await saveBookmark(
                tenant.id,
                marking.id
                  ? { id: marking.id, name: marking.name.trim() }
                  : { name: marking.name.trim(), drive_id: driveId, view, folder_id: folder, path: marking.path, position: bookmarks.length ? Math.max(...bookmarks.map((b) => b.position)) + 1 : 0 },
              )
              setMarking(null)
              loadBookmarks()
            } catch (err) {
              setNotice({ error: (err as Error).message })
            }
            setBusy(null)
          }}
        >
          <div className="span-2">
            <Label htmlFor="drive-mark-name" required>
              Name
            </Label>
            <TextInput id="drive-mark-name" autoFocus value={marking?.name ?? ''} onChange={(e) => setMarking((m) => (m ? { ...m, name: e.target.value } : m))} />
          </div>
          <div className="span-2">
            <Label>Drive path</Label>
            <div className="drive-mark-path">{marking?.path || '—'}</div>
          </div>
          <p className="muted small span-2">Bookmarks are yours: other team members don’t see them.</p>
        </form>
      </Drawer>

      {unmarking && (
        <ConfirmModal
          open
          title={`Remove the bookmark “${unmarking.name}”?`}
          message="Only the bookmark goes: the folder and its files stay in Google Drive."
          confirmLabel="Remove"
          danger
          onCancel={() => setUnmarking(null)}
          onConfirm={async () => {
            const b = unmarking
            setUnmarking(null)
            try {
              await removeBookmark(b.id)
              loadBookmarks()
            } catch (e) {
              setNotice({ error: (e as Error).message })
            }
          }}
        />
      )}

      {trashing && (
        <ConfirmModal
          open
          title={`Move “${trashing.name}” to trash?`}
          message="It goes to Google Drive’s Trash (with everything in it, for a folder). You can restore it from Trash; Google empties Trash after 30 days."
          confirmLabel="Move to trash"
          danger
          onCancel={() => setTrashing(null)}
          onConfirm={async () => {
            const f = trashing
            setTrashing(null)
            try {
              await trashFile(tenant.id, driveId, f.id)
              setNotice({ ok: `${f.name} moved to trash.` })
              load()
            } catch (e) {
              setNotice({ error: (e as Error).message })
            }
          }}
        />
      )}
    </div>
  )
}
