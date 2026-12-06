import { useRef, useState } from 'react'
import {
  ChevronDown,
  Image as ImageIcon,
  Link2,
  Maximize2,
  Minimize2,
  Minus,
  MoreVertical,
  Paperclip,
  PenLine,
  Send,
  Smile,
  Trash2,
  Type,
  X,
} from 'lucide-react'
import { Link } from 'react-router'
import { SearchSelect } from '@/components/SearchSelect'
import { cn } from '@/lib/cn'
import { accountLabel, sendMail, type MailAccount, type OutFile } from './api'
import { EMOJIS, LinkModal, ScheduleModal } from './ComposeTools'
import { RecipientInput } from './RecipientInput'
import { FormatBar, Pop, RichEditor, escapeHtml, htmlToText, type EditorApi } from './RichEditor'

export type Draft = {
  account_id: string | null
  to: string
  cc: string
  bcc: string
  subject: string
  /** plain-text mode: what's typed */
  text: string
  /** the formatted message (the editor's HTML) */
  html?: string
  /** plain-text mode on */
  plain?: boolean
  /** add the mailbox's signature (default on) */
  signature?: boolean
  /** answering this message (same conversation, quoted under the text) */
  reply_to?: string
  /** forwarding: send this message's attachments too */
  forward_of?: string
  forward_files?: string[]
}

export const emptyDraft = (accountId: string | null): Draft => ({ account_id: accountId, to: '', cc: '', bcc: '', subject: '', text: '', html: '', signature: true })

const MAX_TOTAL = 20 * 1024 * 1024
const MAX_PHOTO = 5 * 1024 * 1024

/** From / To (Cc Bcc) / Subject as lines (Gmail style) */
function Fields({
  id,
  accounts,
  draft,
  onChange,
  lockAccount,
  compact,
}: {
  id: string
  accounts: MailAccount[]
  draft: Draft
  onChange: (d: Draft) => void
  lockAccount?: boolean
  compact?: boolean
}) {
  const [showCc, setShowCc] = useState(!!(draft.cc || draft.bcc))
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => onChange({ ...draft, [k]: v })
  const options = accounts.filter((a) => a.is_enabled).map((a) => ({ value: a.id, label: accountLabel(a) }))
  const account = accounts.find((a) => a.id === draft.account_id)
  return (
    <div className="gm-fields">
      {lockAccount ? (
        <div className="gm-line">
          <span className="gm-line-label">From</span>
          <span className="gm-line-text">{account ? accountLabel(account) : '—'}</span>
        </div>
      ) : (
        <div className="gm-line">
          <label className="gm-line-label" htmlFor={`${id}-from`}>
            From
          </label>
          <SearchSelect
            id={`${id}-from`}
            value={draft.account_id}
            onChange={(v) => set('account_id', v)}
            options={options}
            placeholder="Pick a mailbox"
            searchPlaceholder="Search mailboxes"
            className="gm-ss"
          />
        </div>
      )}
      <div className="gm-line">
        <label className="gm-line-label" htmlFor={`${id}-to`}>
          To
        </label>
        <RecipientInput id={`${id}-to`} autoFocus={!compact} value={draft.to} onChange={(v) => set('to', v)} />
        {!showCc && (
          <button type="button" className="gm-ccbcc" onClick={() => setShowCc(true)}>
            Cc Bcc
          </button>
        )}
      </div>
      {showCc && (
        <>
          <div className="gm-line">
            <label className="gm-line-label" htmlFor={`${id}-cc`}>
              Cc
            </label>
            <RecipientInput id={`${id}-cc`} value={draft.cc} onChange={(v) => set('cc', v)} />
          </div>
          <div className="gm-line">
            <label className="gm-line-label" htmlFor={`${id}-bcc`}>
              Bcc
            </label>
            <RecipientInput id={`${id}-bcc`} value={draft.bcc} onChange={(v) => set('bcc', v)} />
          </div>
        </>
      )}
      {!compact && (
        <div className="gm-line">
          <input
            id={`${id}-subject`}
            className="gm-input"
            placeholder="Subject"
            aria-label="Subject"
            value={draft.subject}
            onChange={(e) => set('subject', e.target.value)}
          />
        </div>
      )}
    </div>
  )
}

/** an attachment being added: reading it shows a progress bar, then it's ready to send */
type Upload = { key: string; name: string; size: number; progress: number; file?: OutFile }

/** Gmail's size label: (4,269K) */
const kb = (n: number) => `(${Math.max(1, Math.round(n / 1024)).toLocaleString('en-US')}K)`

/** reads a file for sending, reporting how far it got (0–1) */
function readWithProgress(file: File, onProgress: (p: number) => void): Promise<OutFile> {
  return new Promise((res, rej) => {
    const r = new FileReader()
    r.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total)
    r.onload = () => res({ name: file.name, type: file.type, size: file.size, data: String(r.result).split(',')[1] ?? '' })
    r.onerror = () => rej(new Error(`Couldn't read ${file.name}.`))
    r.readAsDataURL(file)
  })
}

/** attachments as Gmail shows them: one grey row each — name, (size), a progress bar while it loads, × */
function Files({ uploads, onRemove }: { uploads: Upload[]; onRemove: (key: string) => void }) {
  if (!uploads.length) return null
  return (
    <div className="gm-atts">
      {uploads.map((u) => (
        <div key={u.key} className={cn('gm-att', !u.file && 'is-loading')}>
          <span className="gm-att-name" title={u.name}>
            {u.name}
          </span>
          <span className="gm-att-size">{kb(u.size)}</span>
          {!u.file && (
            <span className="gm-att-bar" aria-label="Loading">
              <i style={{ width: `${Math.round(u.progress * 100)}%` }} />
            </span>
          )}
          <button type="button" className="gm-att-x" title="Remove" aria-label={`Remove ${u.name}`} onClick={() => onRemove(u.key)}>
            <X size={15} />
          </button>
        </div>
      ))}
    </div>
  )
}

/** sends the draft (now or at `sendAt`); pictures put into the message go as inline images */
export async function sendDraft(d: Draft, files: OutFile[], sendAt?: Date) {
  if (!d.account_id) throw new Error('Pick the mailbox to send from.')
  if (!d.to.trim()) throw new Error('Add at least one email in To.')
  let html: string | undefined
  let text = d.text
  const inline: (OutFile & { cid: string })[] = []
  if (!d.plain) {
    const box = document.createElement('div')
    box.innerHTML = d.html ?? ''
    box.querySelectorAll('img[src^="data:"]').forEach((img, i) => {
      const src = img.getAttribute('src') ?? ''
      const m = src.match(/^data:([^;]+);base64,(.*)$/)
      if (!m) return img.remove()
      const cid = `img${i}.${Date.now()}@bizdock`
      const ext = m[1].split('/')[1] ?? 'png'
      inline.push({ name: `image-${i + 1}.${ext}`, type: m[1], data: m[2], size: Math.round((m[2].length * 3) / 4), cid })
      img.setAttribute('src', `cid:${cid}`)
    })
    html = box.innerHTML
    text = htmlToText(html)
    if (!text.trim() && !inline.length) html = undefined
  }
  if (!text.trim() && !html && !files.length && !d.forward_of) throw new Error('Write a message.')
  return sendMail({
    account_id: d.account_id,
    to: d.to,
    cc: d.cc,
    bcc: d.bcc,
    subject: d.subject,
    text,
    html,
    signature: d.signature !== false,
    reply_to: d.reply_to,
    forward_of: d.forward_of,
    attachments: [...files, ...inline],
    send_at: sendAt?.toISOString(),
  })
}

/**
 * The writing area + Gmail's bottom toolbar, used by the New Message window and by replies:
 * Send (▾ Schedule send) · Aa formatting · attach · link · emoji · Drive · photo · signature · ⋮ plain text · discard
 */
export function Composer({
  id,
  accounts,
  draft,
  onChange,
  lockAccount,
  compact,
  onDone,
  onDiscard,
}: {
  id: string
  accounts: MailAccount[]
  draft: Draft
  onChange: (d: Draft) => void
  lockAccount?: boolean
  compact?: boolean
  /** sent or scheduled: the message to show */
  onDone: (msg: string, threadId?: string) => void
  onDiscard: () => void
}) {
  const editor = useRef<EditorApi>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const photoInput = useRef<HTMLInputElement>(null)
  const [uploads, setUploads] = useState<Upload[]>([])
  const files = uploads.flatMap((u) => (u.file ? [u.file] : []))
  const loading = uploads.some((u) => !u.file)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [format, setFormat] = useState(false)
  const [linkFor, setLinkFor] = useState<{ text: string; drive?: boolean } | null>(null)
  const [schedule, setSchedule] = useState(false)
  const [sendMenu, setSendMenu] = useState(false)
  const account = accounts.find((a) => a.id === draft.account_id)
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => onChange({ ...draft, [k]: v })

  async function go(at?: Date) {
    setBusy(true)
    setError(null)
    setSchedule(false)
    setSendMenu(false)
    try {
      const r = await sendDraft({ ...draft, html: editor.current?.html() ?? draft.html }, files, at)
      if (r.scheduled)
        onDone(`Scheduled for ${new Date(r.send_at!).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}.`)
      else onDone(r.note ?? 'Message sent.', r.thread_id)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  function addFiles(list: FileList | null) {
    if (!list?.length) return
    setError(null)
    const picked = Array.from(list)
    const total = [...uploads.map((u) => u.size), ...picked.map((f) => f.size)].reduce((t, n) => t + n, 0)
    if (fileInput.current) fileInput.current.value = ''
    if (total > MAX_TOTAL) return setError('Attachments can be up to 20 MB in total.')
    for (const f of picked) {
      const key = `${f.name}-${f.size}-${Math.random().toString(36).slice(2)}`
      setUploads((u) => [...u, { key, name: f.name, size: f.size, progress: 0 }])
      readWithProgress(f, (p) => setUploads((u) => u.map((x) => (x.key === key ? { ...x, progress: p } : x))))
        .then((file) => setUploads((u) => u.map((x) => (x.key === key ? { ...x, progress: 1, file } : x))))
        .catch((e: Error) => {
          setUploads((u) => u.filter((x) => x.key !== key))
          setError(e.message)
        })
    }
  }

  function addPhotos(list: FileList | null) {
    if (!list?.length) return
    for (const f of Array.from(list)) {
      if (!f.type.startsWith('image/')) continue
      if (f.size > MAX_PHOTO) {
        setError(`${f.name} is over 5 MB. Attach it instead.`)
        continue
      }
      const r = new FileReader()
      r.onload = () => editor.current?.insertHtml(`<img src="${String(r.result)}" alt="${escapeHtml(f.name)}" style="max-width:100%">`)
      r.readAsDataURL(f)
    }
    if (photoInput.current) photoInput.current.value = ''
  }

  /** plain text on: the formatting (and pictures in the text) go; off: the text comes back as it is */
  function togglePlain() {
    if (draft.plain) {
      onChange({ ...draft, plain: false, html: escapeHtml(draft.text).replace(/\n/g, '<br>') })
    } else {
      const html = editor.current?.html() ?? draft.html ?? ''
      onChange({ ...draft, plain: true, text: htmlToText(html) })
      setFormat(false)
    }
  }

  const sigOn = draft.signature !== false

  return (
    <div className="gm-composer">
      <Fields id={id} accounts={accounts} draft={draft} onChange={onChange} lockAccount={lockAccount} compact={compact} />

      <div className="gm-write">
        {draft.plain ? (
          <textarea
            className="gm-body"
            aria-label="Message"
            autoFocus={compact}
            rows={compact ? 6 : 12}
            value={draft.text}
            onChange={(e) => set('text', e.target.value)}
          />
        ) : (
          <RichEditor
            key={`${id}-rich`}
            ref={editor}
            initial={draft.html ?? ''}
            onChange={(html) => set('html', html)}
            minHeight={compact ? 120 : 220}
          />
        )}
        {(sigOn && account?.signature) || (draft.reply_to && !draft.forward_of) || draft.forward_files?.length ? (
          <div className="gm-notes">
            {sigOn && account?.signature && <span>Signature added under it: {account.signature.split('\n')[0]}…</span>}
            {draft.reply_to && !draft.forward_of && <span>The earlier email is quoted under your reply.</span>}
            {draft.forward_files?.length ? <span>Forwarded with: {draft.forward_files.join(', ')}</span> : null}
          </div>
        ) : null}
        <Files uploads={uploads} onRemove={(key) => setUploads((u) => u.filter((x) => x.key !== key))} />
      </div>

      {format && !draft.plain && <FormatBar editor={() => editor.current} />}

      <div className="gm-compose-foot">
        <div className="gm-send-split">
          <button type="button" className="gm-send-main" onClick={() => void go()} disabled={busy || loading} title={loading ? 'Wait for the attachments to load' : undefined}>
            {busy ? 'Sending…' : 'Send'}
          </button>
          <div className="gm-pop-wrap">
            <button type="button" className="gm-send-more" title="More send options" aria-label="More send options" disabled={busy || loading} onClick={() => setSendMenu((o) => !o)}>
              <ChevronDown size={16} />
            </button>
            {sendMenu && (
              <div className="gm-pop is-up" data-popover onMouseLeave={() => setSendMenu(false)}>
                <button
                  type="button"
                  className="gm-pop-item"
                  onClick={() => {
                    setSendMenu(false)
                    setSchedule(true)
                  }}
                >
                  <Send size={15} /> Schedule send
                </button>
              </div>
            )}
          </div>
        </div>

        <div className="gm-tools">
          <button
            type="button"
            className={cn('gm-tool', format && 'is-on')}
            title={draft.plain ? 'Formatting is off in plain text mode' : 'Formatting options'}
            aria-label="Formatting options"
            disabled={draft.plain}
            onClick={() => setFormat((f) => !f)}
          >
            <Type size={18} />
          </button>
          <input ref={fileInput} type="file" multiple hidden onChange={(e) => addFiles(e.target.files)} />
          <button type="button" className="gm-tool" title="Attach files" aria-label="Attach files" onClick={() => fileInput.current?.click()}>
            <Paperclip size={18} />
          </button>
          <button
            type="button"
            className="gm-tool"
            title="Insert link"
            aria-label="Insert link"
            disabled={draft.plain}
            onMouseDown={(e) => {
              e.preventDefault()
              editor.current?.saveRange()
            }}
            onClick={() => setLinkFor({ text: editor.current?.selectedText() ?? '' })}
          >
            <Link2 size={18} />
          </button>
          <Pop title="Insert emoji" onOpen={() => editor.current?.saveRange()} button={<Smile size={18} />}>
            {(close) => (
              <div className="gm-emojis">
                {EMOJIS.map((e) => (
                  <button
                    key={e}
                    type="button"
                    onMouseDown={(ev) => ev.preventDefault()}
                    onClick={() => {
                      if (draft.plain) set('text', `${draft.text}${e}`)
                      else editor.current?.insertText(e)
                      close()
                    }}
                  >
                    {e}
                  </button>
                ))}
              </div>
            )}
          </Pop>
          <button
            type="button"
            className="gm-tool"
            title="Insert files using Drive"
            aria-label="Insert files using Drive"
            disabled={draft.plain}
            onMouseDown={(e) => {
              e.preventDefault()
              editor.current?.saveRange()
            }}
            onClick={() => setLinkFor({ text: '', drive: true })}
          >
            <DriveIcon />
          </button>
          <input ref={photoInput} type="file" accept="image/*" multiple hidden onChange={(e) => addPhotos(e.target.files)} />
          <button
            type="button"
            className="gm-tool"
            title="Insert photo"
            aria-label="Insert photo"
            disabled={draft.plain}
            onMouseDown={(e) => {
              e.preventDefault()
              editor.current?.saveRange()
            }}
            onClick={() => photoInput.current?.click()}
          >
            <ImageIcon size={18} />
          </button>
          <Pop title="Signature" button={<PenLine size={18} />}>
            {(close) => (
              <div className="gm-pop-menu">
                <div className="gm-pop-head">Signature</div>
                <button
                  type="button"
                  className={cn('gm-pop-item', !sigOn && 'is-sel')}
                  onClick={() => {
                    set('signature', false)
                    close()
                  }}
                >
                  No signature
                </button>
                <button
                  type="button"
                  className={cn('gm-pop-item', sigOn && 'is-sel')}
                  disabled={!account?.signature}
                  title={account?.signature ? undefined : 'This mailbox has no signature yet'}
                  onClick={() => {
                    set('signature', true)
                    close()
                  }}
                >
                  {account?.signature ? account.signature.split('\n')[0] : 'No signature saved'}
                </button>
                <Link className="gm-pop-item gm-pop-link" to="/connections">
                  Manage signatures
                </Link>
              </div>
            )}
          </Pop>
          <Pop title="More options" button={<MoreVertical size={18} />}>
            {(close) => (
              <div className="gm-pop-menu">
                <button
                  type="button"
                  className={cn('gm-pop-item', draft.plain && 'is-sel')}
                  onClick={() => {
                    togglePlain()
                    close()
                  }}
                >
                  {draft.plain ? '✓ ' : ''}Plain text mode
                </button>
              </div>
            )}
          </Pop>
        </div>

        {error && <span className="err-text gm-foot-err">{error}</span>}
        <button type="button" className="gm-tool gm-push" title="Discard" aria-label="Discard" onClick={onDiscard}>
          <Trash2 size={18} />
        </button>
      </div>

      {linkFor && (
        <LinkModal
          open
          drive={linkFor.drive}
          initialText={linkFor.text}
          onClose={() => setLinkFor(null)}
          onInsert={(text, url) => {
            setLinkFor(null)
            editor.current?.insertHtml(
              linkFor.drive
                ? `<a href="${escapeHtml(url)}" target="_blank">📁 ${escapeHtml(text)}</a>&nbsp;`
                : `<a href="${escapeHtml(url)}" target="_blank">${escapeHtml(text)}</a>&nbsp;`,
            )
          }}
        />
      )}
      <ScheduleModal open={schedule} onClose={() => setSchedule(false)} onPick={(at) => void go(at)} />
    </div>
  )
}

/** Google Drive's triangle */
function DriveIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinejoin="round" aria-hidden>
      <path d="M8.5 3.5h7l6 10.5-3.5 6h-12l-3.5-6z" />
      <path d="M8.5 3.5 15 14h6.5M15.5 3.5 9 14M2.5 14H15M9 14l-3 6" />
    </svg>
  )
}

/** Gmail's "New Message" window: floats at the bottom right; minimise, full size, close */
export function ComposeWindow({
  accounts,
  initial,
  onClose,
  onSent,
}: {
  accounts: MailAccount[]
  initial: Draft
  onClose: () => void
  onSent: (msg: string) => void
}) {
  const [draft, setDraft] = useState<Draft>(initial)
  const [size, setSize] = useState<'normal' | 'min' | 'max'>('normal')
  const title = draft.subject.trim() || (draft.forward_of ? 'Forward' : 'New Message')

  return (
    <>
      {size === 'max' && <div className="gm-compose-backdrop" onMouseDown={() => setSize('normal')} />}
      <div className={cn('gm-compose', `is-${size}`)} role="dialog" aria-label={title}>
        <div className="gm-compose-head" onClick={() => size === 'min' && setSize('normal')}>
          <b className="cell-clip">{title}</b>
          <div className="gm-compose-head-acts" onClick={(e) => e.stopPropagation()}>
            <button type="button" title={size === 'min' ? 'Open' : 'Minimise'} aria-label="Minimise" onClick={() => setSize(size === 'min' ? 'normal' : 'min')}>
              <Minus size={16} />
            </button>
            <button type="button" title={size === 'max' ? 'Exit full screen' : 'Full screen'} aria-label="Full screen" onClick={() => setSize(size === 'max' ? 'normal' : 'max')}>
              {size === 'max' ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
            </button>
            <button type="button" title="Close" aria-label="Close" onClick={onClose}>
              <X size={16} />
            </button>
          </div>
        </div>
        <div className={cn('gm-compose-body', size === 'min' && 'is-hidden')}>
          <Composer
            id="compose"
            accounts={accounts}
            draft={draft}
            onChange={setDraft}
            onDone={(msg) => {
              onSent(msg)
              onClose()
            }}
            onDiscard={onClose}
          />
        </div>
      </div>
    </>
  )
}
