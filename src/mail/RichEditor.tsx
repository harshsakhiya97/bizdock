import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type ReactNode } from 'react'
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  ChevronDown,
  IndentDecrease,
  IndentIncrease,
  Italic,
  List,
  ListOrdered,
  Quote,
  RemoveFormatting,
  Strikethrough,
  Underline,
} from 'lucide-react'
import { useClickOutside } from '@/lib/useClickOutside'
import { cn } from '@/lib/cn'

/** what the compose toolbar can do with the editor */
export type EditorApi = {
  focus: () => void
  /** remember where the cursor is (a pop-up is about to take the focus) */
  saveRange: () => void
  /** run a formatting command at the remembered cursor */
  exec: (cmd: string, value?: string) => void
  insertHtml: (html: string) => void
  insertText: (text: string) => void
  /** the selected text (for “Text to display” in Insert link) */
  selectedText: () => string
  html: () => string
  text: () => string
}

/**
 * The message box with formatting: a contentEditable area (bold, lists, links, pictures …).
 * Its HTML goes to `onChange`; `initial` is only read when it mounts.
 */
export const RichEditor = forwardRef<EditorApi, { initial: string; onChange: (html: string) => void; placeholder?: string; minHeight?: number }>(
  function RichEditor({ initial, onChange, placeholder, minHeight = 220 }, ref) {
    const el = useRef<HTMLDivElement>(null)
    const range = useRef<Range | null>(null)

    useEffect(() => {
      if (el.current) el.current.innerHTML = initial
      // only the first time: after that the editor holds the text
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    function keepRange() {
      const sel = window.getSelection()
      if (sel && sel.rangeCount && el.current?.contains(sel.getRangeAt(0).commonAncestorContainer)) range.current = sel.getRangeAt(0).cloneRange()
    }
    function restore() {
      el.current?.focus()
      const sel = window.getSelection()
      if (range.current && sel) {
        sel.removeAllRanges()
        sel.addRange(range.current)
      }
    }
    const emit = () => onChange(el.current?.innerHTML ?? '')

    useImperativeHandle(ref, () => ({
      focus: () => el.current?.focus(),
      saveRange: keepRange,
      exec: (cmd, value) => {
        restore()
        document.execCommand('styleWithCSS', false, 'false')
        document.execCommand(cmd, false, value)
        keepRange()
        emit()
      },
      insertHtml: (html) => {
        restore()
        document.execCommand('insertHTML', false, html)
        keepRange()
        emit()
      },
      insertText: (text) => {
        restore()
        document.execCommand('insertText', false, text)
        keepRange()
        emit()
      },
      selectedText: () => range.current?.toString() ?? '',
      html: () => el.current?.innerHTML ?? '',
      text: () => el.current?.innerText ?? '',
    }))

    return (
      <div
        ref={el}
        className="gm-editor"
        contentEditable
        suppressContentEditableWarning
        role="textbox"
        aria-multiline="true"
        aria-label="Message"
        data-placeholder={placeholder}
        style={{ minHeight }}
        onInput={emit}
        onKeyUp={keepRange}
        onMouseUp={keepRange}
        onBlur={keepRange}
        onPaste={(e) => {
          // pasted text keeps its line breaks but not the other page's styles
          const text = e.clipboardData.getData('text/plain')
          const html = e.clipboardData.getData('text/html')
          if (html && !/<img/i.test(html)) {
            e.preventDefault()
            document.execCommand('insertText', false, text)
            emit()
          }
        }}
      />
    )
  },
)

/** a small menu that opens from a toolbar button (above it) */
export function Pop({
  button,
  title,
  children,
  up = true,
  onOpen,
}: {
  button: ReactNode
  title: string
  children: (close: () => void) => ReactNode
  up?: boolean
  onOpen?: () => void
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useClickOutside(ref, open, () => setOpen(false))
  return (
    <div className="gm-pop-wrap" ref={ref}>
      <button
        type="button"
        className={cn('gm-tool', open && 'is-on')}
        title={title}
        aria-label={title}
        onMouseDown={(e) => {
          e.preventDefault()
          onOpen?.()
        }}
        onClick={() => setOpen((o) => !o)}
      >
        {button}
      </button>
      {open && (
        <div className={cn('gm-pop', up ? 'is-up' : 'is-down')} data-popover>
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  )
}

const SIZES: [string, string, number][] = [
  ['2', 'Small', 12],
  ['3', 'Normal', 14],
  ['5', 'Large', 19],
  ['6', 'Huge', 26],
]
const COLORS = ['#000000', '#444444', '#888888', '#d93025', '#e37400', '#f9ab00', '#188038', '#1a73e8', '#6366f1', '#a142f4', '#e52592', '#ffffff']

/** one formatting button (keeps the text selection) */
function FmtBtn({ editor, cmd, value, title, children }: { editor: () => EditorApi | null; cmd: string; value?: string; title: string; children: ReactNode }) {
  return (
    <button
      type="button"
      className="gm-tool gm-tool-sm"
      title={title}
      aria-label={title}
      onMouseDown={(e) => {
        e.preventDefault()
        editor()?.saveRange()
      }}
      onClick={() => editor()?.exec(cmd, value)}
    >
      {children}
    </button>
  )
}

/** Gmail's formatting bar (Aa): size, bold, italic, underline, colour, align, lists, indent, quote, strike, clear */
export function FormatBar({ editor }: { editor: () => EditorApi | null }) {
  const run = (cmd: string, value?: string) => editor()?.exec(cmd, value)
  const save = () => editor()?.saveRange()
  return (
    <div className="gm-formatbar">
      <Pop
        title="Size"
        onOpen={save}
        button={
          <span className="gm-size-btn">
            Size <ChevronDown size={13} />
          </span>
        }
      >
        {(close) =>
          SIZES.map(([v, label, px]) => (
            <button
              key={v}
              type="button"
              className="gm-pop-item"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                run('fontSize', v)
                close()
              }}
            >
              <span style={{ fontSize: px }}>{label}</span>
            </button>
          ))
        }
      </Pop>
      <span className="gm-sep" />
      <FmtBtn editor={editor} cmd="bold" title="Bold">
        <Bold size={16} />
      </FmtBtn>
      <FmtBtn editor={editor} cmd="italic" title="Italic">
        <Italic size={16} />
      </FmtBtn>
      <FmtBtn editor={editor} cmd="underline" title="Underline">
        <Underline size={16} />
      </FmtBtn>
      <Pop
        title="Text colour"
        onOpen={save}
        button={
          <span className="gm-color-btn">
            A<i />
          </span>
        }
      >
        {(close) => (
          <div className="gm-swatches">
            {COLORS.map((c) => (
              <button
                key={c}
                type="button"
                style={{ background: c }}
                title={c}
                aria-label={c}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  run('foreColor', c)
                  close()
                }}
              />
            ))}
          </div>
        )}
      </Pop>
      <span className="gm-sep" />
      <Pop title="Align" onOpen={save} button={<AlignLeft size={16} />}>
        {(close) => (
          <div className="gm-pop-row">
            {(
              [
                ['justifyLeft', AlignLeft, 'Left'],
                ['justifyCenter', AlignCenter, 'Centre'],
                ['justifyRight', AlignRight, 'Right'],
              ] as const
            ).map(([cmd, I, label]) => (
              <button
                key={cmd}
                type="button"
                className="gm-tool gm-tool-sm"
                title={label}
                aria-label={label}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  run(cmd)
                  close()
                }}
              >
                <I size={16} />
              </button>
            ))}
          </div>
        )}
      </Pop>
      <FmtBtn editor={editor} cmd="insertOrderedList" title="Numbered list">
        <ListOrdered size={16} />
      </FmtBtn>
      <FmtBtn editor={editor} cmd="insertUnorderedList" title="Bulleted list">
        <List size={16} />
      </FmtBtn>
      <FmtBtn editor={editor} cmd="outdent" title="Indent less">
        <IndentDecrease size={16} />
      </FmtBtn>
      <FmtBtn editor={editor} cmd="indent" title="Indent more">
        <IndentIncrease size={16} />
      </FmtBtn>
      <span className="gm-sep" />
      <FmtBtn editor={editor} cmd="formatBlock" value="blockquote" title="Quote">
        <Quote size={16} />
      </FmtBtn>
      <FmtBtn editor={editor} cmd="strikeThrough" title="Strikethrough">
        <Strikethrough size={16} />
      </FmtBtn>
      <FmtBtn editor={editor} cmd="removeFormat" title="Remove formatting">
        <RemoveFormatting size={16} />
      </FmtBtn>
    </div>
  )
}

/** HTML → the plain text version sent alongside it */
export function htmlToText(html: string) {
  const d = document.createElement('div')
  d.innerHTML = html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|blockquote|h\d)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
  d.querySelectorAll('a[href]').forEach((a) => {
    const href = a.getAttribute('href') ?? ''
    if (href && a.textContent && a.textContent !== href) a.textContent = `${a.textContent} (${href})`
  })
  return (d.textContent ?? '').replace(/ /g, ' ').replace(/\n{3,}/g, '\n\n').trim()
}

export const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
