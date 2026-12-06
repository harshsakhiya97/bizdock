import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { Ban, ChevronLeft, ChevronRight, Clock, Inbox, Mail, MailOpen, Paperclip, Pencil, RefreshCw, Search, Send, X } from 'lucide-react'
import { ConfirmModal, Empty } from '@/components/ui'
import { SearchSelect } from '@/components/SearchSelect'
import { cn } from '@/lib/cn'
import { MAIL_CHANGED, cancelScheduled, listAccounts, listScheduled, listThreads, type ScheduledMail, shortWhen, syncMail, unreadByAccount, type MailAccount, type MailThread } from './api'
import { ComposeWindow, emptyDraft, type Draft } from './ComposeForm'
import { ThreadView } from './ThreadView'

type Folder = 'inbox' | 'unread' | 'sent' | 'scheduled'
const FOLDERS: { id: Folder; label: string; icon: typeof Inbox }[] = [
  { id: 'inbox', label: 'Inbox', icon: Inbox },
  { id: 'unread', label: 'Unread', icon: MailOpen },
  { id: 'sent', label: 'Sent', icon: Send },
  { id: 'scheduled', label: 'Scheduled', icon: Clock },
]
const SIZES = [20, 50, 100]
/** each mailbox's colour dot (list + left menu) */
const DOTS = ['#6366f1', '#16a34a', '#ea580c', '#0891b2', '#db2777', '#ca8a04']

const changed = () => window.dispatchEvent(new Event(MAIL_CHANGED))

/** BizDock admin → Email, laid out like Gmail: search + Compose on top; Inbox / Unread / Sent tabs (and the mailbox) next to
 *  refresh; the list (or one conversation) under it; a floating New Message window. */
export function EmailPage() {
  const navigate = useNavigate()
  const openId = useParams()['*'] || null
  const [accounts, setAccounts] = useState<MailAccount[] | null>(null)
  const [folder, setFolder] = useState<Folder>('inbox')
  const [accountId, setAccountId] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [rows, setRows] = useState<MailThread[] | null>(null)
  const [unread, setUnread] = useState<Record<string, number>>({})
  const [error, setError] = useState<string | null>(null)
  const [toast, setToast] = useState<{ text: string; bad?: boolean } | null>(null)
  const [compose, setComposeState] = useState<{ d: Draft; n: number } | null>(null)
  const setCompose = (d: Draft | null) => setComposeState((c) => (d ? { d, n: (c?.n ?? 0) + 1 } : null))
  const [syncing, setSyncing] = useState(false)
  const [page, setPage] = useState(1)
  const [perPage, setPerPage] = useState(20)
  // Scheduled: emails waiting to go (and ones that failed)
  const [sched, setSched] = useState<ScheduledMail[]>([])
  const [cancelling, setCancelling] = useState<ScheduledMail | null>(null)
  const [cancelBusy, setCancelBusy] = useState(false)

  useEffect(() => {
    listAccounts().then(setAccounts, (e: Error) => setError(e.message))
  }, [])

  const load = useCallback(() => {
    listThreads({ folder: folder === 'sent' ? 'sent' : 'inbox', accountId, unread: folder === 'unread', search: query }).then(
      (r) => {
        setRows(r)
        setError(null)
      },
      (e: Error) => setError(e.message),
    )
    void unreadByAccount().then(setUnread, () => undefined)
    void listScheduled().then(setSched, () => undefined)
  }, [folder, accountId, query])

  // search waits for typing to pause; the list refreshes itself every minute (new mail comes every 2 minutes)
  useEffect(() => {
    const t = window.setTimeout(load, query ? 300 : 0)
    return () => window.clearTimeout(t)
  }, [load, query])
  useEffect(() => {
    const t = window.setInterval(load, 60_000)
    return () => window.clearInterval(t)
  }, [load])

  // the toast at the bottom hides itself
  useEffect(() => {
    if (!toast) return
    const t = window.setTimeout(() => setToast(null), toast.bad ? 8000 : 4000)
    return () => window.clearTimeout(t)
  }, [toast])

  async function refresh() {
    setSyncing(true)
    try {
      const r = await syncMail(accountId ?? undefined)
      const added = r.accounts.reduce((t, a) => t + (a.added ?? 0), 0)
      const bad = r.accounts.filter((a) => a.error)
      setToast(
        bad.length
          ? { text: bad.map((a) => `${a.email}: ${a.error}`).join(' · '), bad: true }
          : { text: added ? `${added} new email${added === 1 ? '' : 's'}.` : 'No new emails.' },
      )
      load()
      changed()
    } catch (e) {
      setToast({ text: (e as Error).message, bad: true })
    } finally {
      setSyncing(false)
    }
  }

  function pickFolder(f: Folder) {
    setFolder(f)
    setPage(1)
    if (openId) navigate('/email')
  }
  function pickAccount(id: string | null) {
    setAccountId(id)
    setPage(1)
    if (openId) navigate('/email')
  }

  const byId = useMemo(() => new Map((accounts ?? []).map((a) => [a.id, a])), [accounts])
  const dotOf = (id: string) => DOTS[Math.max(0, (accounts ?? []).findIndex((a) => a.id === id)) % DOTS.length]
  const enabled = (accounts ?? []).filter((a) => a.is_enabled)
  const many = (accounts?.length ?? 0) > 1
  const totalUnread = Object.entries(unread)
    .filter(([id]) => !accountId || id === accountId)
    .reduce((t, [, n]) => t + n, 0)

  const schedShown = sched.filter(
    (m) =>
      (!accountId || m.account_id === accountId) &&
      (!query.trim() || `${m.to_text} ${m.subject ?? ''} ${m.snippet ?? ''}`.toLowerCase().includes(query.trim().toLowerCase())),
  )
  const total = folder === 'scheduled' ? schedShown.length : (rows?.length ?? 0)
  const pages = Math.max(1, Math.ceil(total / perPage))
  const current = Math.min(page, pages)
  const slice = (rows ?? []).slice((current - 1) * perPage, current * perPage)
  const openIndex = openId && rows ? rows.findIndex((r) => r.id === openId) : -1

  if (accounts && accounts.length === 0)
    return (
      <div className="card">
        <Empty icon={Mail}>
          No mailbox connected yet. Add support@ / tech@ in{' '}
          <Link className="link" to="/connections">
            System Connections → Email
          </Link>
          .
        </Empty>
      </div>
    )

  return (
    <div className="gm">
      {/* search + Compose on top; the folder tabs and the list (or one conversation) under it */}
      <section className="gm-main">
        <div className="gm-top">
        <div className="gm-search">
          <Search size={18} />
          <input
            type="search"
            placeholder="Search mail"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setPage(1)
              if (openId) navigate('/email')
            }}
          />
          {query && (
            <button type="button" className="gm-tool" aria-label="Clear search" onClick={() => setQuery('')}>
              <X size={16} />
            </button>
          )}
        </div>
          <button
            type="button"
            className="gm-compose-btn"
            disabled={!enabled.length}
            onClick={() => setCompose(emptyDraft(accountId ?? enabled[0]?.id ?? null))}
          >
            <Pencil size={18} /> Compose
          </button>
        </div>

        <div className="gm-panel">
          {openId ? (
            <ThreadView
              threadId={openId}
              accounts={accounts ?? []}
              position={openIndex >= 0 ? { index: openIndex, total } : null}
              onBack={() => navigate('/email')}
              onPrev={openIndex > 0 ? () => navigate(`/email/${rows![openIndex - 1].id}`) : undefined}
              onNext={openIndex >= 0 && openIndex < total - 1 ? () => navigate(`/email/${rows![openIndex + 1].id}`) : undefined}
              onChanged={(msg) => {
                if (msg) setToast({ text: msg })
                load()
                changed()
              }}
              onForward={(d) => setCompose(d)}
            />
          ) : (
            <>
              <div className="gm-toolbar">
                {many && (
                  <SearchSelect
                    value={accountId ?? ''}
                    onChange={(v) => pickAccount(v || null)}
                    options={[
                      { value: '', label: 'All mailboxes' },
                      ...(accounts ?? []).map((a) => ({ value: a.id, label: unread[a.id] ? `${a.email} (${unread[a.id]})` : a.email })),
                    ]}
                    className="input-sm gm-mailbox"
                    style={{ width: 230 }}
                    ariaLabel="Mailbox"
                    searchPlaceholder="Search mailboxes"
                  />
                )}
                <nav className="gm-tabs">
                  {FOLDERS.map(({ id, label, icon: I }) => (
                    <button key={id} type="button" className={cn('gm-tab', folder === id && 'is-active')} onClick={() => pickFolder(id)}>
                      <I size={16} />
                      <span>{label}</span>
                      {(id === 'inbox' || id === 'unread') && totalUnread > 0 && <b>{totalUnread}</b>}
                      {id === 'scheduled' && schedShown.length > 0 && <b>{schedShown.length}</b>}
                    </button>
                  ))}
                </nav>
                <div className="gm-toolbar-end">
                  <select
                    className="gm-rows"
                    value={perPage}
                    onChange={(e) => {
                      setPerPage(Number(e.target.value))
                      setPage(1)
                    }}
                    aria-label="Rows per page"
                  >
                    {SIZES.map((s) => (
                      <option key={s} value={s}>
                        {s} rows
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="gm-tool"
                    title="Check for new mail"
                    aria-label="Check for new mail"
                    onClick={() => void refresh()}
                    disabled={syncing}
                  >
                    <RefreshCw size={17} className={cn(syncing && 'spin')} />
                  </button>
                  <span className="gm-count">
                    {total === 0 ? '0' : `${(current - 1) * perPage + 1}–${Math.min(current * perPage, total)}`} of {total}
                  </span>
                  <button type="button" className="gm-tool" title="Newer" aria-label="Newer" disabled={current <= 1} onClick={() => setPage(current - 1)}>
                    <ChevronLeft size={18} />
                  </button>
                  <button type="button" className="gm-tool" title="Older" aria-label="Older" disabled={current >= pages} onClick={() => setPage(current + 1)}>
                    <ChevronRight size={18} />
                  </button>
                </div>
              </div>

              {error ? (
                <div className="empty danger-text">{error}</div>
              ) : folder === 'scheduled' ? (
                schedShown.length === 0 ? (
                  <Empty icon={Clock}>{query ? 'No scheduled emails match your search.' : 'No scheduled emails. Use the arrow next to Send → Schedule send.'}</Empty>
                ) : (
                  <ul className="gm-list">
                    {schedShown.slice((current - 1) * perPage, current * perPage).map((m) => (
                      <li key={m.id} className="gm-row is-unread is-static">
                        <span className="gm-row-who">
                          {many && <span className="gm-dot" style={{ background: dotOf(m.account_id) }} title={byId.get(m.account_id)?.email} />}
                          <span className="cell-clip">To: {m.to_text}</span>
                        </span>
                        <span className="gm-row-text">
                          <span className="gm-row-subject">{m.subject || '(no subject)'}</span>
                          {m.status === 'failed' ? (
                            <span className="gm-row-snippet danger-text"> - Not sent: {m.error}</span>
                          ) : (
                            m.snippet && <span className="gm-row-snippet"> - {m.snippet}</span>
                          )}
                        </span>
                        <button type="button" className="gm-tool" title="Cancel this email" aria-label="Cancel this email" onClick={() => setCancelling(m)}>
                          <Ban size={15} />
                        </button>
                        <span className={cn('gm-row-when', m.status === 'failed' && 'danger-text')}>
                          {m.status === 'sending'
                            ? 'Sending…'
                            : new Date(m.send_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}
                        </span>
                      </li>
                    ))}
                  </ul>
                )
              ) : !rows ? (
                <div className="empty">Loading…</div>
              ) : rows.length === 0 ? (
                <Empty icon={folder === 'sent' ? Send : Inbox}>
                  {query
                    ? 'No emails match your search.'
                    : folder === 'unread'
                      ? 'No unread emails.'
                      : folder === 'sent'
                        ? 'Nothing sent yet.'
                        : 'No emails yet.'}
                </Empty>
              ) : (
                <ul className="gm-list">
                  {slice.map((t) => (
                    <li key={t.id} className={cn('gm-row', t.unread_count > 0 && 'is-unread')} onClick={() => navigate(`/email/${t.id}`)}>
                      <span className="gm-row-who">
                        {many && <span className="gm-dot" style={{ background: dotOf(t.account_id) }} title={byId.get(t.account_id)?.email} />}
                        <span className="cell-clip">{folder === 'sent' ? `To: ${t.participants || '—'}` : t.participants || '—'}</span>
                        {t.message_count > 1 && <span className="gm-n">{t.message_count}</span>}
                      </span>
                      <span className="gm-row-text">
                        <span className="gm-row-subject">{t.subject || '(no subject)'}</span>
                        {t.snippet && <span className="gm-row-snippet"> - {t.snippet}</span>}
                      </span>
                      <span className="gm-row-att">{t.has_attachments && <Paperclip size={14} aria-label="Has attachments" />}</span>
                      <span className="gm-row-when">{shortWhen(t.last_message_at)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
      </section>

      {compose && (
        <ComposeWindow
          key={compose.n}
          accounts={accounts ?? []}
          initial={compose.d}
          onClose={() => setCompose(null)}
          onSent={(msg) => {
            setToast({ text: msg })
            load()
          }}
        />
      )}

      <ConfirmModal
        open={!!cancelling}
        icon={Ban}
        danger
        title="Cancel this email?"
        message={`“${cancelling?.subject || '(no subject)'}” to ${cancelling?.to_text ?? ''} won’t be sent.`}
        confirmLabel="Cancel email"
        busy={cancelBusy}
        onConfirm={() => {
          if (!cancelling) return
          setCancelBusy(true)
          cancelScheduled(cancelling.id)
            .then(() => {
              setToast({ text: 'Scheduled email cancelled.' })
              setCancelling(null)
              load()
            })
            .catch((e: Error) => setToast({ text: e.message, bad: true }))
            .finally(() => setCancelBusy(false))
        }}
        onCancel={() => setCancelling(null)}
      />

      {toast && (
        <div className={cn('gm-toast', toast.bad && 'is-bad')} role="status">
          <span>{toast.text}</span>
          <button type="button" aria-label="Close" onClick={() => setToast(null)}>
            <X size={15} />
          </button>
        </div>
      )}
    </div>
  )
}
