import { useState } from 'react'
import { CalendarClock, X } from 'lucide-react'
import { Modal } from '@/components/Modal'
import { Hint, Label, TextInput } from '@/components/Field'

/** Insert link: text to show + web address (Gmail's dialog) */
export function LinkModal({
  open,
  initialText,
  onClose,
  onInsert,
  drive,
}: {
  open: boolean
  initialText: string
  onClose: () => void
  onInsert: (text: string, url: string) => void
  /** Google Drive: the same, worded for a Drive file */
  drive?: boolean
}) {
  const [text, setText] = useState(initialText)
  const [url, setUrl] = useState('')
  const [err, setErr] = useState<string | null>(null)
  function insert() {
    let u = url.trim()
    if (!u) return setErr(drive ? 'Paste the Drive link.' : 'Enter the web address.')
    if (!/^(https?:|mailto:|tel:)/i.test(u)) u = /@/.test(u) && !/\//.test(u) ? `mailto:${u}` : `https://${u}`
    if (drive && !/google\.com/i.test(u)) return setErr('That isn’t a Google Drive link.')
    onInsert(text.trim() || (drive ? 'Google Drive file' : u), u)
  }
  return (
    <Modal
      open={open}
      onClose={onClose}
      width={480}
      title={drive ? 'Insert files using Drive' : 'Edit link'}
      footer={
        <>
          <button type="button" className="btn btn-outline" onClick={onClose}>
            Cancel
          </button>
          <div className="foot-end">
            {err && <p className="err-text">{err}</p>}
            <button type="button" className="btn btn-primary" onClick={insert}>
              Insert
            </button>
          </div>
        </>
      }
    >
      <div className="stack">
        {drive && (
          <div className="note">
            In Google Drive: right-click the file → Share → set “Anyone with the link” → Copy link, then paste it here.
          </div>
        )}
        <div>
          <Label htmlFor="lk-url" required>
            {drive ? 'Drive link' : 'Web address or email'}
          </Label>
          <TextInput
            id="lk-url"
            autoFocus
            placeholder={drive ? 'https://drive.google.com/file/d/…' : 'https://…'}
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && insert()}
          />
        </div>
        <div>
          <Label htmlFor="lk-text">Text to display</Label>
          <TextInput id="lk-text" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && insert()} />
          <Hint>Empty: the {drive ? 'file is shown as “Google Drive file”' : 'address itself'}.</Hint>
        </div>
      </div>
    </Modal>
  )
}

/** India time, as the local date/time box wants it: 2026-12-07T08:00 */
function istInput(d: Date) {
  const ist = new Date(d.getTime() + 330 * 60_000)
  return ist.toISOString().slice(0, 16)
}
/** a time today / tomorrow / Monday in India time */
function istAt(daysAhead: number, hour: number) {
  const now = new Date(Date.now() + 330 * 60_000)
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + daysAhead, hour, 0) - 330 * 60_000)
  return d
}
const nextMonday = () => {
  const now = new Date(Date.now() + 330 * 60_000)
  const add = ((8 - now.getUTCDay()) % 7) || 7
  return istAt(add, 8)
}
const label = (d: Date) =>
  d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false })

/** Schedule send, as in Gmail: three quick picks, or Select date and time (India time) */
export function ScheduleModal({ open, onClose, onPick }: { open: boolean; onClose: () => void; onPick: (at: Date) => void }) {
  const [picking, setPicking] = useState(false)
  const [custom, setCustom] = useState(() => istInput(istAt(1, 9)))
  const [err, setErr] = useState<string | null>(null)
  const picks: [string, Date][] = [
    ['Tomorrow morning', istAt(1, 8)],
    ['Tomorrow afternoon', istAt(1, 13)],
    ['Monday morning', nextMonday()],
  ]
  function close() {
    setPicking(false)
    setErr(null)
    onClose()
  }
  function pickCustom() {
    const [d, t] = custom.split('T')
    if (!d || !t) return setErr('Pick a date and time.')
    const [y, m, day] = d.split('-').map(Number)
    const [h, min] = t.split(':').map(Number)
    const at = new Date(Date.UTC(y, m - 1, day, h, min) - 330 * 60_000)
    if (at.getTime() < Date.now() + 60_000) return setErr('Pick a time in the future.')
    setPicking(false)
    onPick(at)
  }
  return (
    <Modal open={open} onClose={close} width={440} className="gm-sched">
      <div className="gm-sched-head">
        <div>
          <h3>Schedule send</h3>
          <p>India Standard Time</p>
        </div>
        <button type="button" className="gm-tool" aria-label="Close" onClick={close}>
          <X size={20} />
        </button>
      </div>
      {!picking ? (
        <>
          <div className="gm-sched-list">
            {picks.map(([name, at]) => (
              <button key={name} type="button" className="gm-sched-item" onClick={() => onPick(at)}>
                <span>{name}</span>
                <span className="muted">{label(at)}</span>
              </button>
            ))}
          </div>
          <button type="button" className="gm-sched-pick" onClick={() => setPicking(true)}>
            <CalendarClock size={20} /> Select date and time
          </button>
        </>
      ) : (
        <div className="gm-sched-custom">
          <input
            type="datetime-local"
            className="input"
            aria-label="Date and time"
            value={custom}
            min={istInput(new Date())}
            onChange={(e) => {
              setCustom(e.target.value)
              setErr(null)
            }}
          />
          {err && <p className="err-text">{err}</p>}
          <div className="gm-sched-actions">
            <button type="button" className="btn btn-outline" onClick={() => setPicking(false)}>
              Back
            </button>
            <button type="button" className="btn btn-primary" onClick={pickCustom}>
              Schedule send
            </button>
          </div>
        </div>
      )}
    </Modal>
  )
}

/** the common emojis, Gmail-picker style */
export const EMOJIS =
  '😀 😃 😄 😁 😆 😅 😂 🤣 😊 😇 🙂 🙃 😉 😌 😍 🥰 😘 😋 😛 😜 🤪 😎 🤩 🥳 😏 😒 😞 😔 😟 😕 🙁 😣 😖 😫 😩 🥺 😢 😭 😤 😠 😡 🤯 😳 😱 😨 😰 😥 🤗 🤔 🤭 🤫 😶 😐 😑 😬 🙄 😯 😴 🤤 😪 😷 🤒 🤕 👍 👎 👌 ✌️ 🤞 🤝 🙏 👏 🙌 👋 💪 👀 ❤️ 🧡 💛 💚 💙 💜 🖤 💯 ✅ ❌ ⭐ 🌟 ✨ 🔥 🎉 🎊 🎁 🏆 🥇 📌 📎 📅 📞 📧 💼 💰 🚀 💡 ⚡ ⏰ 📈 📉 ☕ 🍰 🌹 🇮🇳'.split(
    ' ',
  )
