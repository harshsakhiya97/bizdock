import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useClickOutside } from '@/lib/useClickOutside'
import { ArrowLeft, ChevronDown, ChevronLeft, ChevronRight, Forward, Paperclip, Reply, ReplyAll } from 'lucide-react'
import { Avatar } from '@/components/Avatar'
import { cn } from '@/lib/cn'
import {
  attachmentUrl,
  fullWhen,
  getThread,
  markThreadRead,
  searchContacts,
  type Addr,
  sizeText,
  type MailAccount,
  type MailMessage,
  type MailThread,
} from './api'
import { Composer, type Draft } from './ComposeForm'

const re = (s: string | null, p: 'Re' | 'Fwd') => {
  const subject = s ?? ''
  return new RegExp(`^${p}:`, 'i').test(subject) ? subject : `${p}: ${subject}`.trim()
}

/** One conversation, Gmail style: back arrow + position on top, the subject, every message, then Reply / Forward. */
export function ThreadView({
  threadId,
  accounts,
  position,
  onBack,
  onPrev,
  onNext,
  onChanged,
  onForward,
}: {
  threadId: string
  accounts: MailAccount[]
  /** "3 of 120" */
  position: { index: number; total: number } | null
  onBack: () => void
  onPrev?: () => void
  onNext?: () => void
  /** something changed (read, sent): refresh the list */
  onChanged: (msg?: string) => void
  /** forwarding opens the New Message window */
  onForward: (d: Draft) => void
}) {
  const [thread, setThread] = useState<MailThread | null>(null)
  const [messages, setMessages] = useState<MailMessage[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [openIds, setOpenIds] = useState<Set<string>>(new Set())
  const [draft, setDraft] = useState<Draft | null>(null)
  const bottom = useRef<HTMLDivElement>(null)

  const account = accounts.find((a) => a.id === thread?.account_id) ?? null
  const mine = useMemo(() => new Set(accounts.map((a) => a.email)), [accounts])
  // names for addresses the message itself gives without one (from this conversation, or anyone already in the mail)
  const [names, setNames] = useState<Record<string, string>>({})
  useEffect(() => {
    if (!messages) return
    const known: Record<string, string> = {}
    for (const a of accounts) if (a.display_name) known[a.email] = a.display_name
    for (const m of messages) {
      if (m.from_email && m.from_name) known[m.from_email] = m.from_name
      for (const x of [...m.to_list, ...m.cc_list, ...m.bcc_list]) if (x.name) known[x.address] = x.name
    }
    setNames(known)
    const missing = [...new Set(messages.flatMap((m) => [...m.to_list, ...m.cc_list, ...m.bcc_list].map((x) => x.address)))].filter((a) => !known[a]).slice(0, 10)
    let live = true
    void Promise.all(missing.map((a) => searchContacts(a).then((r) => r.find((c) => c.address === a && c.name)).catch(() => undefined))).then((found) => {
      if (!live) return
      const more: Record<string, string> = {}
      for (const c of found) if (c?.name) more[c.address] = c.name
      if (Object.keys(more).length) setNames((n) => ({ ...more, ...n }))
    })
    return () => {
      live = false
    }
  }, [messages, accounts])

  function load(id: string, scroll = false) {
    getThread(id).then(
      ({ thread: t, messages: m }) => {
        setThread(t)
        setMessages(m)
        // the latest message and every unread one open; earlier ones fold to one line
        setOpenIds(new Set(m.filter((x, i) => i === m.length - 1 || !x.is_read).map((x) => x.id)))
        if (t && t.unread_count > 0) void markThreadRead(id).then(() => onChanged(), () => undefined)
        if (scroll) window.setTimeout(() => bottom.current?.scrollIntoView({ behavior: 'smooth' }), 100)
      },
      (e: Error) => setError(e.message),
    )
  }

  useEffect(() => {
    setThread(null)
    setMessages(null)
    setError(null)
    setDraft(null)
    load(threadId)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threadId])

  function startReply(m: MailMessage, all: boolean) {
    const fromMe = m.folder === 'sent'
    const to = fromMe ? m.to_list.map((x) => x.address) : [m.reply_to || m.from_email || '']
    const cc = all
      ? [...(fromMe ? [] : m.to_list.map((x) => x.address)), ...m.cc_list.map((x) => x.address)].filter(
          (x) => !mine.has(x) && !to.includes(x),
        )
      : []
    setDraft({
      account_id: m.account_id,
      to: to.filter(Boolean).join(', '),
      cc: [...new Set(cc)].join(', '),
      bcc: '',
      subject: re(m.subject, 'Re'),
      text: '',
      reply_to: m.id,
      html: '',
      signature: true,
    })
    window.setTimeout(() => bottom.current?.scrollIntoView({ behavior: 'smooth' }), 50)
  }

  function forward(m: MailMessage) {
    onForward({
      account_id: m.account_id,
      to: '',
      cc: '',
      bcc: '',
      subject: re(m.subject, 'Fwd'),
      text: '',
      forward_of: m.id,
      html: '',
      signature: true,
      forward_files: m.attachments.filter((a) => a.path).map((a) => a.name),
    })
  }

  const last = messages?.[messages.length - 1]

  return (
    <div className="gm-view">
      <div className="gm-toolbar">
        <button type="button" className="gm-tool" title="Back" aria-label="Back" onClick={onBack}>
          <ArrowLeft size={18} />
        </button>
        <div className="gm-toolbar-end">
          {position && (
            <span className="gm-count">
              {position.index + 1} of {position.total}
            </span>
          )}
          <button type="button" className="gm-tool" title="Newer" aria-label="Newer" disabled={!onPrev} onClick={onPrev}>
            <ChevronLeft size={18} />
          </button>
          <button type="button" className="gm-tool" title="Older" aria-label="Older" disabled={!onNext} onClick={onNext}>
            <ChevronRight size={18} />
          </button>
        </div>
      </div>

      <div className="gm-view-body">
        {error ? (
          <div className="empty danger-text">{error}</div>
        ) : !messages ? (
          <div className="empty">Loading…</div>
        ) : (
          <>
            <div className="gm-subject">
              <h2>{thread?.subject || '(no subject)'}</h2>
              {account && <span className="gm-label">{account.display_name || account.email}</span>}
            </div>

            {messages.map((m) => (
              <MessageItem
                key={m.id}
                m={m}
                names={names}
                mine={mine}
                open={openIds.has(m.id)}
                onToggle={() =>
                  setOpenIds((s) => {
                    const n = new Set(s)
                    if (n.has(m.id)) n.delete(m.id)
                    else n.add(m.id)
                    return n
                  })
                }
                onReply={() => startReply(m, false)}
                onForward={() => forward(m)}
              />
            ))}

            {draft ? (
              <div className="gm-reply">
                <Avatar name={account?.display_name || account?.email || 'Me'} size={36} />
                <div className="gm-reply-box">
                  <Composer
                    id="reply"
                    accounts={accounts}
                    draft={draft}
                    onChange={setDraft}
                    lockAccount
                    compact
                    onDone={(msg) => {
                      setDraft(null)
                      onChanged(msg)
                      load(threadId, true)
                    }}
                    onDiscard={() => setDraft(null)}
                  />
                </div>
              </div>
            ) : (
              last && (
                <div className="gm-reply-actions">
                  <button type="button" className="gm-pill" onClick={() => startReply(last, false)}>
                    <Reply size={16} /> Reply
                  </button>
                  <button type="button" className="gm-pill" onClick={() => startReply(last, true)}>
                    <ReplyAll size={16} /> Reply all
                  </button>
                  <button type="button" className="gm-pill" onClick={() => forward(last)}>
                    <Forward size={16} /> Forward
                  </button>
                </div>
              )
            )}
            <div ref={bottom} />
          </>
        )}
      </div>
    </div>
  )
}

function MessageItem({
  m,
  names,
  mine,
  open,
  onToggle,
  onReply,
  onForward,
}: {
  m: MailMessage
  names: Record<string, string>
  mine: Set<string>
  open: boolean
  onToggle: () => void
  onReply: () => void
  onForward: () => void
}) {
  const name = m.from_name || m.from_email || 'Unknown'
  const snippet = (m.text_body ?? '').replace(/\s+/g, ' ').slice(0, 160)
  return (
    <div className={cn('gm-msg', !open && 'is-folded')}>
      <div className="gm-msg-head" onClick={onToggle}>
        <Avatar name={name} size={40} />
        <div className="gm-msg-who">
          <div className="gm-msg-from">
            <b>{name}</b>
            {m.from_name && open && <span className="muted small">&lt;{m.from_email}&gt;</span>}
          </div>
          {open ? (
            <Recipients m={m} names={names} mine={mine} />
          ) : (
            <div className="muted small cell-clip">{snippet}</div>
          )}
        </div>
        <span className="muted small nowrap">{fullWhen(m.sent_at)}</span>
        {open && (
          <div className="gm-msg-acts" onClick={(e) => e.stopPropagation()}>
            <button type="button" className="gm-tool" title="Reply" aria-label="Reply" onClick={onReply}>
              <Reply size={18} />
            </button>
            <button type="button" className="gm-tool" title="Forward" aria-label="Forward" onClick={onForward}>
              <Forward size={18} />
            </button>
          </div>
        )}
      </div>
      {open && (
        <>
          <div className="gm-msg-body">
            {m.html_body ? <HtmlBody html={m.html_body} m={m} /> : <div className="mail-text">{m.text_body}</div>}
          </div>
          {m.attachments.length > 0 && (
            <div className="gm-msg-files">
              {m.attachments.map((a, i) => (
                <AttachmentChip key={i} a={a} />
              ))}
            </div>
          )}
        </>
      )}
    </div>
  )
}

/** Gmail's “to Meera ▾”: short names (“me” for your own mailboxes); the arrow opens from / to / cc / date / subject */
function Recipients({ m, names, mine }: { m: MailMessage; names: Record<string, string>; mine: Set<string> }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useClickOutside(ref, open, () => setOpen(false))
  const nameOf = (x: Addr) => x.name || names[x.address] || ''
  const short = (x: Addr) => (mine.has(x.address) ? 'me' : nameOf(x).split(/\s+/)[0] || x.address.split('@')[0])
  const full = (x: Addr) => (nameOf(x) ? `${nameOf(x)} <${x.address}>` : x.address)
  const all = [...m.to_list, ...m.cc_list, ...m.bcc_list.map((x) => ({ ...x, bcc: true }))]
  const line = all.map((x) => ('bcc' in x ? `bcc: ${short(x)}` : short(x))).join(', ') || '—'
  const fromName = m.from_name || names[m.from_email ?? ''] || ''
  const rows: [string, ReactNode][] = [
    ['from', fromName ? <><b>{fromName}</b> &lt;{m.from_email}&gt;</> : m.from_email],
    ...(m.reply_to && m.reply_to !== m.from_email ? ([['reply-to', m.reply_to]] as [string, ReactNode][]) : []),
    ['to', m.to_list.map(full).join(', ') || '—'],
    ...(m.cc_list.length ? ([['cc', m.cc_list.map(full).join(', ')]] as [string, ReactNode][]) : []),
    ...(m.bcc_list.length ? ([['bcc', m.bcc_list.map(full).join(', ')]] as [string, ReactNode][]) : []),
    ['date', new Date(m.sent_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })],
    ['subject', m.subject || '(no subject)'],
    ['mailed-by', (m.from_email ?? '').split('@')[1] || '—'],
  ]
  return (
    <div className="gm-to" ref={ref} onClick={(e) => e.stopPropagation()}>
      <button type="button" className="gm-to-btn" onClick={() => setOpen((o) => !o)} aria-expanded={open} title="Show details">
        <span className="cell-clip">to {line}</span>
        <ChevronDown size={14} />
      </button>
      {open && (
        <div className="gm-to-pop" data-popover>
          <table>
            <tbody>
              {rows.map(([k, v]) => (
                <tr key={k}>
                  <th>{k}:</th>
                  <td>{v}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

function AttachmentChip({ a }: { a: MailMessage['attachments'][number] }) {
  const [err, setErr] = useState<string | null>(null)
  if (!a.path)
    return (
      <span className="mail-chip is-off" title="Too big to copy into BizDock. Open it in cPanel webmail.">
        <Paperclip size={12} /> {a.name} <small>{sizeText(a.size)}</small>
      </span>
    )
  return (
    <button
      type="button"
      className="mail-chip"
      title={err ?? 'Open'}
      onClick={() =>
        void attachmentUrl(a.path!).then(
          (u) => window.open(u, '_blank', 'noopener'),
          (e: Error) => setErr(e.message),
        )
      }
    >
      <Paperclip size={12} /> {a.name} <small>{sizeText(a.size)}</small>
    </button>
  )
}

/** the email's own HTML in a locked frame (no scripts); pictures sent inside the email are shown too */
function HtmlBody({ html, m }: { html: string; m: MailMessage }) {
  const frame = useRef<HTMLIFrameElement>(null)
  const [doc, setDoc] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    const inline = m.attachments.filter((a) => a.cid && a.path && html.includes(`cid:${a.cid}`))
    void Promise.all(inline.map((a) => attachmentUrl(a.path!).then((u) => [a.cid!, u] as const).catch(() => null))).then((pairs) => {
      if (!live) return
      let out = html
      for (const p of pairs) if (p) out = out.split(`cid:${p[0]}`).join(p[1])
      setDoc(
        `<!doctype html><html><head><meta charset="utf-8"><base target="_blank"><style>body{margin:0;font:14px/1.5 -apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#1f2937;word-break:break-word}img{max-width:100%;height:auto}blockquote{margin:0 0 0 .8ex;border-left:2px solid #ddd;padding-left:1ex;color:#555}</style></head><body>${out}</body></html>`,
      )
    })
    return () => {
      live = false
    }
  }, [html, m.attachments])

  function fit() {
    const f = frame.current
    const d = f?.contentDocument
    if (f && d?.body) f.style.height = `${Math.min(6000, d.documentElement.scrollHeight + 4)}px`
  }

  if (!doc) return <div className="muted small">Loading…</div>
  return (
    <iframe
      ref={frame}
      title="Email"
      className="mail-frame"
      sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
      srcDoc={doc}
      onLoad={() => {
        fit()
        window.setTimeout(fit, 400)
        window.setTimeout(fit, 1500)
        frame.current?.contentDocument?.querySelectorAll('img').forEach((img) => img.addEventListener('load', fit))
      }}
    />
  )
}
