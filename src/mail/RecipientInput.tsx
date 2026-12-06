import { useEffect, useRef, useState, type ReactNode } from 'react'
import { searchContacts, type Contact } from './api'

const COLORS = ['#d14f73', '#a347ba', '#b0285c', '#e8710a', '#1a73e8', '#795548', '#188038', '#5f6368', '#c5221f', '#0b8043']
const colorOf = (s: string) => COLORS[[...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % COLORS.length]

/** the typed part in bold, like Gmail */
function mark(text: string, q: string): ReactNode {
  const i = q ? text.toLowerCase().indexOf(q.toLowerCase()) : -1
  if (i < 0) return text
  return (
    <>
      {text.slice(0, i)}
      <b>{text.slice(i, i + q.length)}</b>
      {text.slice(i + q.length)}
    </>
  )
}

/**
 * To / Cc / Bcc box: addresses separated by commas; while typing, people already in the mail are suggested
 * (↑ ↓ to move, Enter or Tab to pick, Esc to close).
 */
export function RecipientInput({
  id,
  value,
  onChange,
  autoFocus,
}: {
  id: string
  value: string
  onChange: (v: string) => void
  autoFocus?: boolean
}) {
  const [list, setList] = useState<Contact[]>([])
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const wrap = useRef<HTMLDivElement>(null)
  // what's being typed: after the last comma
  const token = value.split(/[,;]/).pop()?.trim() ?? ''

  useEffect(() => {
    if (!open || !token) return setList([])
    let live = true
    const t = window.setTimeout(() => {
      searchContacts(token).then(
        (r) => {
          if (!live) return
          // already in the box: not suggested again
          const have = new Set(value.toLowerCase().split(/[,;]/).map((x) => x.trim().replace(/^.*<(.+)>$/, '$1')))
          setList(r.filter((c) => !have.has(c.address) || c.address === token.toLowerCase()))
          setActive(0)
        },
        () => live && setList([]),
      )
    }, 120)
    return () => {
      live = false
      window.clearTimeout(t)
    }
  }, [token, open, value])

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => !wrap.current?.contains(e.target as Node) && setOpen(false)
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])

  function pick(c: Contact) {
    const parts = value.split(/[,;]/)
    parts.pop()
    const kept = parts.map((x) => x.trim()).filter(Boolean)
    onChange([...kept, c.address].join(', ') + ', ')
    setList([])
  }

  const shown = open && token && list.length > 0

  return (
    <div className="gm-rcpt" ref={wrap}>
      <input
        id={id}
        className="gm-input"
        autoFocus={autoFocus}
        autoComplete="off"
        value={value}
        onFocus={() => setOpen(true)}
        onChange={(e) => {
          onChange(e.target.value)
          setOpen(true)
        }}
        onKeyDown={(e) => {
          if (!shown) return
          if (e.key === 'ArrowDown') {
            e.preventDefault()
            setActive((a) => Math.min(a + 1, list.length - 1))
          } else if (e.key === 'ArrowUp') {
            e.preventDefault()
            setActive((a) => Math.max(a - 1, 0))
          } else if (e.key === 'Enter' || e.key === 'Tab') {
            e.preventDefault()
            pick(list[active])
          } else if (e.key === 'Escape') {
            e.stopPropagation()
            setOpen(false)
          }
        }}
      />
      {shown && (
        <ul className="gm-suggest" role="listbox" data-popover>
          {list.map((c, i) => (
            <li key={c.address} role="option" aria-selected={i === active}>
              <button
                type="button"
                className={i === active ? 'is-active' : undefined}
                onMouseEnter={() => setActive(i)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(c)}
              >
                <span className="gm-suggest-av" style={{ background: colorOf(c.address) }}>
                  {(c.name || c.address).trim()[0]?.toLowerCase()}
                </span>
                <span className="gm-suggest-text">
                  <span className="gm-suggest-name">{mark(c.name || c.address, token)}</span>
                  <span className="gm-suggest-mail">{mark(c.address, token)}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
