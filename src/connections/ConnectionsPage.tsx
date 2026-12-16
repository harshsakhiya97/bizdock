import { useCallback, useEffect, useState } from 'react'
import { CircleAlert, HardDrive, Mail, Megaphone, Pause, Play, PlugZap, RefreshCw, Settings, Share2, Trash2, Video } from 'lucide-react'
import { Act, Acts } from '@/components/Acts'
import { Modal } from '@/components/Modal'
import { ConfirmModal, PageHead } from '@/components/ui'
import { cn } from '@/lib/cn'
import { ago, listAccounts, removeAccount, setAccountEnabled, syncMail, type MailAccount } from '@/mail/api'
import { EmailAccountDrawer } from './EmailAccountDrawer'
import { providerOf } from './mailProviders'
import { ZoomAppDrawer } from './ZoomAppDrawer'
import { GoogleAppDrawer } from './GoogleAppDrawer'
import { MetaAppDrawer } from './MetaAppDrawer'
import { metaAppStatus, type MetaKeyStatus } from './metaApp'
import { googleAppStatus, googleConnections, type GoogleConnection, type GoogleKeyStatus } from './googleApp'
import { zoomAppStatus, zoomConnections, type SecretStatus, type ZoomConnection } from './zoomApp'
import { BizDockDriveDrawer } from './BizDockDriveDrawer'
import { bizdockDriveProgress, bizdockDriveStatus, gb, type BizDockDrive, type BizDockDriveProgress } from './bizdockDrive'

/** what BizDock's Google app is used for (one line each; add a line when another Google service is connected) */
const GOOGLE_USES: [string, string][] = [
  ['Google Ads', 'spend, campaigns and results (read only)'],
  ['Google Drive', 'the Drive page, Zoom recordings saved into it'],
  ['YouTube', 'Social Media Tracker: Sign in with Google (exact subscribers) and public channels'],
]

/** BizDock admin → System Connections: the platform's own services. For now: Email (cPanel mailboxes). */
export function ConnectionsPage() {
  const [rows, setRows] = useState<MailAccount[] | null>(null)
  const [notice, setNotice] = useState<{ ok?: string; error?: string }>({})
  const [editing, setEditing] = useState<{ account: MailAccount | null } | null>(null)
  const [removing, setRemoving] = useState<MailAccount | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [listOpen, setListOpen] = useState(false)
  // Zoom app: BizDock's own Zoom app (every client's Connect with Zoom)
  const [zoomKeys, setZoomKeys] = useState<SecretStatus[]>([])
  const [zoomConns, setZoomConns] = useState<ZoomConnection[]>([])
  const [zoomOpen, setZoomOpen] = useState(false)
  const [zoomList, setZoomList] = useState(false)
  const loadZoom = useCallback(() => {
    zoomAppStatus().then(setZoomKeys, (e: Error) => setNotice({ error: e.message }))
    zoomConnections().then(setZoomConns, () => undefined)
  }, [])
  useEffect(loadZoom, [loadZoom])
  // Google Ads app: BizDock's own Google app (every client's Connect Google Ads)
  const [gKeys, setGKeys] = useState<GoogleKeyStatus[]>([])
  const [gConns, setGConns] = useState<GoogleConnection[]>([])
  const [gOpen, setGOpen] = useState(false)
  const [gList, setGList] = useState(false)
  const loadGoogle = useCallback(() => {
    googleAppStatus().then(setGKeys, () => undefined)
    googleConnections().then(setGConns, () => undefined)
  }, [])
  useEffect(loadGoogle, [loadGoogle])
  // Meta app: BizDock's own Meta app (every client's Social Media Tracker → Continue with Facebook)
  const [mKeys, setMKeys] = useState<MetaKeyStatus[]>([])
  const [mOpen, setMOpen] = useState(false)
  const loadMeta = useCallback(() => {
    metaAppStatus().then(setMKeys, () => undefined)
  }, [])
  useEffect(loadMeta, [loadMeta])

  // BizDock Drive: BizDock's own Google Drive, a copy of every client's recordings
  const [bzd, setBzd] = useState<BizDockDrive | null>(null)
  const [bzdProgress, setBzdProgress] = useState<BizDockDriveProgress[]>([])
  const [bzdOpen, setBzdOpen] = useState(false)
  const loadBzd = useCallback(() => {
    bizdockDriveStatus().then(setBzd, () => undefined)
    bizdockDriveProgress().then(setBzdProgress, () => undefined)
  }, [])
  useEffect(loadBzd, [loadBzd])
  // the Connect popup comes back to this page: tell the page that opened it, and close
  useEffect(() => {
    const q = new URLSearchParams(window.location.search)
    const back = q.get('bizdock_drive')
    if (!back) return
    const message = q.get('message') ?? ''
    if (window.opener && window.opener !== window) {
      window.opener.postMessage({ bizdockDrive: back, message }, window.location.origin)
      window.close()
      return
    }
    setNotice(back === 'ok' ? { ok: message } : { error: message })
    window.history.replaceState(null, '', window.location.pathname)
  }, [])

  const load = useCallback(() => {
    listAccounts().then(setRows, (e: Error) => setNotice({ error: e.message }))
  }, [])
  useEffect(load, [load])

  async function sync(a: MailAccount) {
    setBusy(a.id)
    setNotice({})
    try {
      const r = await syncMail(a.id)
      const x = r.accounts[0]
      setNotice(x?.error ? { error: `${a.email}: ${x.error}` } : { ok: `${a.email}: ${x?.added ? `${x.added} new emails` : 'no new emails'}.` })
    } catch (e) {
      setNotice({ error: (e as Error).message })
    } finally {
      setBusy(null)
      load()
    }
  }

  async function toggle(a: MailAccount) {
    try {
      await setAccountEnabled(a.id, !a.is_enabled)
      load()
    } catch (e) {
      setNotice({ error: (e as Error).message })
    }
  }

  async function remove() {
    if (!removing) return
    setBusy(removing.id)
    try {
      await removeAccount(removing.id)
      setNotice({ ok: `${removing.email} removed from BizDock. The mail on the server is untouched.` })
      setRemoving(null)
      load()
    } catch (e) {
      setNotice({ error: (e as Error).message })
    } finally {
      setBusy(null)
    }
  }

  const count = rows?.length ?? 0
  const zoomReady = zoomKeys.length > 0 && zoomKeys.every((k) => k.is_set)
  // the YouTube API key is optional: ready = the OAuth client
  const gReady = gKeys.filter((k) => k.key !== 'YOUTUBE_API_KEY').length > 0 && gKeys.filter((k) => k.key !== 'YOUTUBE_API_KEY').every((k) => k.is_set)
  const mReady = ['META_SOCIAL_APP_ID', 'META_SOCIAL_APP_SECRET'].every((k) => mKeys.some((x) => x.key === k && x.is_set))
  const active = (rows ?? []).filter((a) => a.is_enabled).length
  const broken = (rows ?? []).filter((a) => a.is_enabled && a.status === 'error').length
  const lastChecked = (rows ?? []).reduce<string | null>((t, a) => (a.last_synced_at && (!t || a.last_synced_at > t) ? a.last_synced_at : t), null)

  async function syncAll() {
    setBusy('all')
    setNotice({})
    try {
      const r = await syncMail()
      const added = r.accounts.reduce((t, x) => t + (x.added ?? 0), 0)
      const bad = r.accounts.filter((x) => x.error)
      setNotice(bad.length ? { error: bad.map((x) => `${x.email}: ${x.error}`).join(' · ') } : { ok: added ? `${added} new email${added === 1 ? '' : 's'}.` : 'No new emails.' })
    } catch (e) {
      setNotice({ error: (e as Error).message })
    } finally {
      setBusy(null)
      load()
    }
  }

  return (
    <>
      <PageHead title="System Connections" subtitle="Services BizDock itself uses." />

      {notice.error && <div className="alert alert-error" style={{ marginBottom: -8 }}>{notice.error}</div>}
      {notice.ok && <div className="alert alert-success" style={{ marginBottom: -8 }}>{notice.ok}</div>}

      <div className="int-grid">
        <section className="card int-card">
          <div className="int-top">
            <div className="int-icon" style={{ ['--c' as string]: '#2563eb' }}>
              <Mail size={20} />
            </div>
            <div className="int-title">
              <b>Email</b>
              <span className={cn('badge', !count ? 'badge-muted' : broken ? 'badge-danger' : 'badge-success')}>
                {count ? `${count} mailbox${count === 1 ? '' : 'es'} · ` : ''}
                {!count ? 'Not connected' : broken ? 'Needs attention' : 'Connected'}
              </span>
            </div>
          </div>
          <p className="int-desc">Your mailboxes on cPanel, Gmail / Google Workspace, Zoho or Yahoo (support@, tech@ …), read and answered from BizDock.</p>
          <div className="int-used">
            <span>Used for</span> Email in the menu: inbox, replies and new emails from these addresses
          </div>

          {count > 0 && (
            <button type="button" className="int-summary" onClick={() => setListOpen(true)}>
              <span>
                <b>
                  {count} mailbox{count === 1 ? '' : 'es'}
                </b>{' '}
                · {active} checking for mail
                {broken > 0 && <span className="int-summary-err"> · {broken} not working</span>}
              </span>
              <span className="int-summary-link">View mailboxes</span>
            </button>
          )}

          <div className="int-foot">
            <span className="muted small">{count ? `New mail every 2 minutes · checked ${ago(lastChecked)}` : 'Not set up yet'}</span>
            <div className="row">
              {active > 0 && (
                <button type="button" className="btn btn-outline btn-sm" disabled={!!busy} onClick={() => void syncAll()}>
                  {busy === 'all' ? 'Checking…' : 'Check now'}
                </button>
              )}
              <button type="button" className="btn btn-sm btn-primary" onClick={() => setEditing({ account: null })}>
                <PlugZap size={14} /> {count ? 'Add mailbox' : 'Connect'}
              </button>
            </div>
          </div>
        </section>

        <section className="card int-card">
          <div className="int-top">
            <div className="int-icon" style={{ ['--c' as string]: '#2d8cff' }}>
              <Video size={20} />
            </div>
            <div className="int-title">
              <b>Zoom app</b>
              <span className={cn('badge', zoomReady ? 'badge-success' : zoomKeys.some((k) => k.is_set) ? 'badge-danger' : 'badge-muted')}>
                {zoomReady ? 'Keys saved' : zoomKeys.some((k) => k.is_set) ? 'Keys missing' : 'Not set up'}
              </span>
            </div>
          </div>
          <p className="int-desc">BizDock’s own Zoom app (made with tech@bizdock.in). Every client’s “Connect with Zoom” uses these keys.</p>
          <div className="int-used">
            <span>Used for</span> Clients connect their Zoom in one click: meetings, registrations, recordings and reports
          </div>

          {zoomConns.length > 0 && (
            <button type="button" className="int-summary" onClick={() => setZoomList(true)}>
              <span>
                <b>
                  {new Set(zoomConns.map((c) => c.tenant_name)).size} client{new Set(zoomConns.map((c) => c.tenant_name)).size === 1 ? '' : 's'}
                </b>{' '}
                · {zoomConns.length} Zoom account{zoomConns.length === 1 ? '' : 's'} connected
                {zoomConns.some((c) => c.status === 'error') && (
                  <span className="int-summary-err"> · {zoomConns.filter((c) => c.status === 'error').length} need reconnecting</span>
                )}
              </span>
              <span className="int-summary-link">View accounts</span>
            </button>
          )}

          <div className="int-foot">
            <span className="muted small">{zoomReady ? `Keys saved ${ago(zoomKeys.map((k) => k.updated_at ?? '').sort().pop() ?? null)}` : 'Paste the Zoom app’s keys once'}</span>
            <button type="button" className="btn btn-sm btn-primary" onClick={() => setZoomOpen(true)}>
              <PlugZap size={14} /> {zoomReady ? 'Settings' : 'Set up'}
            </button>
          </div>
        </section>

        <section className="card int-card">
          <div className="int-top">
            <div className="int-icon" style={{ ['--c' as string]: '#4285f4' }}>
              <Megaphone size={20} />
            </div>
            <div className="int-title">
              <b>Google app</b>
              <span className={cn('badge', gReady ? 'badge-success' : gKeys.some((k) => k.is_set) ? 'badge-danger' : 'badge-muted')}>
                {gReady ? 'Keys saved' : gKeys.some((k) => k.is_set) ? 'Keys missing' : 'Not set up'}
              </span>
            </div>
          </div>
          <p className="int-desc">BizDock’s own Google app (Google Cloud project, made with tech@bizdock.in). Every client’s Google connections (Connect Google Ads, Connect Google Drive, Sign in with Google for YouTube…) use these keys.</p>
          <div className="int-used">
            <span>Used for</span> clients connect in one click:
            <ul className="int-used-list">
              {GOOGLE_USES.map(([what, how]) => (
                <li key={what}>
                  <b>{what}</b> · {how}
                </li>
              ))}
            </ul>
          </div>

          {gConns.length > 0 && (
            <button type="button" className="int-summary" onClick={() => setGList(true)}>
              <span>
                <b>
                  {gConns.length} client{gConns.length === 1 ? '' : 's'}
                </b>{' '}
                · {gConns.reduce((n, c) => n + (c.accounts ?? 0), 0)} ad account{gConns.reduce((n, c) => n + (c.accounts ?? 0), 0) === 1 ? '' : 's'}
                {gConns.some((c) => c.status === 'error') && (
                  <span className="int-summary-err"> · {gConns.filter((c) => c.status === 'error').length} need reconnecting</span>
                )}
              </span>
              <span className="int-summary-link">View clients</span>
            </button>
          )}

          <div className="int-foot">
            <span className="muted small">{gReady ? `Keys saved ${ago(gKeys.filter((k) => k.is_set).map((k) => k.updated_at ?? '').sort().pop() ?? null)}` : 'Paste the Google app’s keys once'}</span>
            <button type="button" className="btn btn-sm btn-primary" onClick={() => setGOpen(true)}>
              <PlugZap size={14} /> {gReady ? 'Settings' : 'Set up'}
            </button>
          </div>
        </section>

        <section className="card int-card">
          <div className="int-top">
            <div className="int-icon" style={{ ['--c' as string]: '#1877f2' }}>
              <Share2 size={20} />
            </div>
            <div className="int-title">
              <b>Meta app</b>
              <span className={cn('badge', mReady ? 'badge-success' : mKeys.some((k) => k.is_set) ? 'badge-danger' : 'badge-muted')}>
                {mReady ? 'Keys saved' : mKeys.some((k) => k.is_set) ? 'Keys missing' : 'Not set up'}
              </span>
            </div>
          </div>
          <p className="int-desc">BizDock’s own Meta app (Facebook Login for Business). Every client’s Social Media Tracker → Continue with Facebook uses these keys.</p>
          <div className="int-used">
            <span>Used for</span> clients connect in one click:
            <ul className="int-used-list">
              <li>
                <b>Facebook pages</b> · followers, posts and post views
              </li>
              <li>
                <b>Instagram</b> · accounts linked to those pages: exact followers and post insights
              </li>
            </ul>
          </div>
          <div className="int-foot">
            <span className="muted small">{mReady ? `Keys saved ${ago(mKeys.filter((k) => k.is_set).map((k) => k.updated_at ?? '').sort().pop() ?? null)}` : 'Paste the Meta app’s keys once'}</span>
            <button type="button" className="btn btn-sm btn-primary" onClick={() => setMOpen(true)}>
              <PlugZap size={14} /> {mReady ? 'Settings' : 'Set up'}
            </button>
          </div>
        </section>

        <section className="card int-card">
          <div className="int-top">
            <div className="int-icon" style={{ ['--c' as string]: '#0f9d58' }}>
              <HardDrive size={20} />
            </div>
            <div className="int-title">
              <b>BizDock Drive</b>
              <span
                className={cn(
                  'badge',
                  bzd?.status === 'connected' && bzd.root_folder_id ? 'badge-success' : bzd?.status === 'error' || (bzd?.status === 'connected' && !bzd.root_folder_id) ? 'badge-danger' : 'badge-muted',
                )}
              >
                {bzd?.status === 'connected' ? (bzd.root_folder_id ? 'Connected' : 'Pick a folder') : bzd?.status === 'error' ? 'Needs reconnecting' : 'Not connected'}
              </span>
            </div>
          </div>
          <p className="int-desc">BizDock’s own Google Drive: a copy of every client’s recordings, one folder per client.</p>
          <div className="int-used">
            <span>Used for</span> every client, always:
            <ul className="int-used-list">
              <li>
                <b>Zoom</b> · every file of every recording, before the client’s own Drive
              </li>
              <li>
                <b>Callyzer Recording</b> · call recordings
              </li>
              <li>
                <b>AI Call Recording</b> · AI calls’ recordings
              </li>
            </ul>
          </div>
          {bzdProgress.length > 0 && (
            <button type="button" className="int-summary" onClick={() => setBzdOpen(true)}>
              <span>
                <b>{bzdProgress.reduce((n, x) => n + x.done, 0).toLocaleString('en-IN')}</b> of {bzdProgress.reduce((n, x) => n + x.files, 0).toLocaleString('en-IN')} files copied ·{' '}
                {gb(bzdProgress.reduce((n, x) => n + x.bytes_done, 0))}
                {bzdProgress.some((x) => x.failed > 0) && <span className="int-summary-err"> · {bzdProgress.reduce((n, x) => n + x.failed, 0)} failed</span>}
              </span>
              <span className="int-summary-link">View</span>
            </button>
          )}
          <div className="int-foot">
            <span className="muted small">
              {bzd?.status === 'connected' ? `${bzd.google_email ?? ''}${bzd.root_folder_name ? ` · ${bzd.root_folder_name}` : ''}` : 'Connect once with your Google Drive'}
            </span>
            <button type="button" className="btn btn-sm btn-primary" onClick={() => setBzdOpen(true)}>
              <PlugZap size={14} /> {bzd?.status === 'connected' ? 'Settings' : 'Connect'}
            </button>
          </div>
        </section>
      </div>

      <BizDockDriveDrawer
        open={bzdOpen}
        status={bzd}
        onClose={() => setBzdOpen(false)}
        onChanged={(msg) => {
          if (msg) setNotice(/couldn|didn|expired|refused|wasn/i.test(msg) ? { error: msg } : { ok: msg })
          loadBzd()
        }}
      />

      <MetaAppDrawer
        open={mOpen}
        status={mKeys}
        onClose={() => setMOpen(false)}
        onSaved={(msg) => {
          setNotice({ ok: msg })
          loadMeta()
        }}
      />

      {listOpen && rows && rows.length > 0 && (
        <Modal open onClose={() => setListOpen(false)} width={680} title={`Email · ${count} mailbox${count === 1 ? '' : 'es'}`}>
          <div className="int-accounts">
            {rows.map((a) => (
              <div key={a.id} className="int-account">
                <div className="int-account-main">
                  <b title={a.email}>
                    {a.email}
                    {a.display_name ? <span className="muted"> · {a.display_name}</span> : null}
                  </b>
                  <span className="muted small">
                    {!a.is_enabled ? 'Paused' : a.status === 'error' ? 'Not working' : `Checked ${ago(a.last_synced_at)}`} · {providerOf(a.provider).label.replace(/ \(.*\)$/, '')}
                  </span>
                </div>
                <Acts className="int-account-actions">
                  <Act icon={RefreshCw} label="Check for new mail now" spin={busy === a.id} disabled={!!busy || !a.is_enabled} onClick={() => void sync(a)} />
                  <Act icon={a.is_enabled ? Pause : Play} label={a.is_enabled ? 'Pause' : 'Resume'} onClick={() => void toggle(a)} />
                  <Act
                    icon={Settings}
                    label="Settings"
                    onClick={() => {
                      setListOpen(false)
                      setEditing({ account: a })
                    }}
                  />
                  <Act
                    icon={Trash2}
                    label="Remove"
                    tone="danger"
                    onClick={() => {
                      setListOpen(false)
                      setRemoving(a)
                    }}
                  />
                </Acts>
                {a.is_enabled && a.status === 'error' && a.last_error && (
                  <div className="int-err" style={{ flexBasis: '100%' }}>
                    <CircleAlert size={14} /> {a.last_error}
                  </div>
                )}
              </div>
            ))}
          </div>
        </Modal>
      )}

      <ZoomAppDrawer
        open={zoomOpen}
        status={zoomKeys}
        onClose={() => setZoomOpen(false)}
        onSaved={(msg) => {
          setNotice({ ok: msg })
          loadZoom()
        }}
      />

      <GoogleAppDrawer
        open={gOpen}
        status={gKeys}
        onClose={() => setGOpen(false)}
        onSaved={(msg) => {
          setNotice({ ok: msg })
          loadGoogle()
        }}
      />

      {gList && (
        <Modal open onClose={() => setGList(false)} width={680} title={`Google Ads · ${gConns.length} client${gConns.length === 1 ? '' : 's'} connected`}>
          <div className="int-accounts">
            {gConns.map((c, i) => (
              <div key={i} className="int-account">
                <div className="int-account-main">
                  <b>{c.tenant_name}</b>
                  <span className="muted small">
                    {c.google_email || 'Google login'} · {c.accounts} ad account{c.accounts === 1 ? '' : 's'} ·{' '}
                    {c.status === 'error' ? 'Needs reconnecting' : `Connected ${ago(c.connected_at)}`}
                  </span>
                </div>
                {c.status === 'error' && c.last_error && (
                  <div className="int-err" style={{ flexBasis: '100%' }}>
                    <CircleAlert size={14} /> {c.last_error}
                  </div>
                )}
              </div>
            ))}
          </div>
        </Modal>
      )}

      {zoomList && (
        <Modal open onClose={() => setZoomList(false)} width={680} title={`Zoom · ${zoomConns.length} account${zoomConns.length === 1 ? '' : 's'} connected`}>
          <div className="int-accounts">
            {zoomConns.map((c, i) => (
              <div key={i} className="int-account">
                <div className="int-account-main">
                  <b>{c.tenant_name}</b>
                  <span className="muted small">
                    {c.zoom_email || 'Zoom user'} · {c.status === 'error' ? 'Needs reconnecting' : `Connected ${ago(c.connected_at)}`}
                  </span>
                </div>
                {c.status === 'error' && c.last_error && (
                  <div className="int-err" style={{ flexBasis: '100%' }}>
                    <CircleAlert size={14} /> {c.last_error}
                  </div>
                )}
              </div>
            ))}
          </div>
        </Modal>
      )}

      <EmailAccountDrawer
        open={!!editing}
        account={editing?.account ?? null}
        onClose={() => setEditing(null)}
        onSaved={(msg) => {
          setNotice(/failed/.test(msg) ? { error: msg } : { ok: msg })
          load()
        }}
      />

      <ConfirmModal
        open={!!removing}
        icon={Trash2}
        danger
        title="Remove this mailbox?"
        message={`${removing?.email ?? ''} and the mail copied into BizDock will be removed. The mailbox and its mail on cPanel stay as they are.`}
        confirmLabel="Remove"
        busy={!!busy}
        onConfirm={() => void remove()}
        onCancel={() => setRemoving(null)}
      />
    </>
  )
}
