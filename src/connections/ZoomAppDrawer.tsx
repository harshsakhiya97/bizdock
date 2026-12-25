import { useEffect, useState, type FormEvent } from 'react'
import { Check, Copy } from 'lucide-react'
import { Button } from '@/components/Button'
import { Drawer } from '@/components/Drawer'
import { Hint, Label, PasswordInput, TextInput } from '@/components/Field'
import { CopySavedKey } from './CopySavedKey'
import { FormPromptTabs, PromptBox } from './PromptBox'
import { ZOOM_APP_PROMPT, ZOOM_EVENT_URL, ZOOM_REDIRECT_URL, saveZoomApp, type SecretKey, type SecretStatus } from './zoomApp'

const TABS = [
  ['keys', 'Keys'],
  ['steps', 'Prompt & steps'],
] as const

/** a URL to paste into an app's settings (Zoom, Google), with Copy */
export function CopyUrl({ label, url, hint }: { label: string; url: string; hint: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="span-2">
      <Label>{label}</Label>
      <div className="row" style={{ gap: 8 }}>
        <TextInput readOnly value={url} onFocus={(e) => e.currentTarget.select()} />
        <button
          type="button"
          className="btn btn-outline"
          onClick={() =>
            void navigator.clipboard.writeText(url).then(() => {
              setCopied(true)
              window.setTimeout(() => setCopied(false), 1500)
            })
          }
        >
          {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <Hint>{hint}</Hint>
    </div>
  )
}

/** Admin → System Connections → Zoom app: paste BizDock's Zoom app keys (used by every client's Connect with Zoom) */
export function ZoomAppDrawer({
  open,
  status,
  onClose,
  onSaved,
}: {
  open: boolean
  status: SecretStatus[]
  onClose: () => void
  onSaved: (msg: string) => void
}) {
  const [tab, setTab] = useState<'keys' | 'steps'>('keys')
  const [f, setF] = useState<Record<SecretKey, string>>({ ZOOM_OAUTH_CLIENT_ID: '', ZOOM_OAUTH_CLIENT_SECRET: '', ZOOM_WEBHOOK_SECRET: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const st = (k: SecretKey) => status.find((s) => s.key === k)

  useEffect(() => {
    if (!open) return
    setTab('keys')
    setError(null)
    setF({ ZOOM_OAUTH_CLIENT_ID: st('ZOOM_OAUTH_CLIENT_ID')?.preview ?? '', ZOOM_OAUTH_CLIENT_SECRET: '', ZOOM_WEBHOOK_SECRET: '' })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    const missing = (['ZOOM_OAUTH_CLIENT_ID', 'ZOOM_OAUTH_CLIENT_SECRET', 'ZOOM_WEBHOOK_SECRET'] as SecretKey[]).filter((k) => !f[k].trim() && !st(k)?.is_set)
    if (missing.length) return setError('Fill in the Client ID, Client Secret and Secret Token.')
    setBusy(true)
    setError(null)
    try {
      const id = f.ZOOM_OAUTH_CLIENT_ID.trim()
      await saveZoomApp({ ...f, ZOOM_OAUTH_CLIENT_ID: id && id !== st('ZOOM_OAUTH_CLIENT_ID')?.preview ? id : '' })
      onSaved('Zoom app keys saved. Clients’ Connect with Zoom uses them now.')
      onClose()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const set = (k: SecretKey, v: string) => setF((p) => ({ ...p, [k]: v }))

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="Zoom app"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <div className="foot-end">
            {error && <p className="err-text">{error}</p>}
            <Button type="submit" form="zoom-app" disabled={busy}>
              {busy ? 'Saving…' : 'Save'}
            </Button>
          </div>
        </>
      }
    >
      <FormPromptTabs tabs={TABS} value={tab} onChange={setTab} />

      {tab === 'keys' ? (
        <form id="zoom-app" onSubmit={onSubmit} className="form-grid mail-form">
          <div className="span-2">
            <Label htmlFor="za-id" required>
              Client ID
            </Label>
            <TextInput id="za-id" placeholder="From the Zoom app → App Credentials" value={f.ZOOM_OAUTH_CLIENT_ID} onChange={(e) => set('ZOOM_OAUTH_CLIENT_ID', e.target.value)} />
          </div>
          <div>
            <Label htmlFor="za-secret" required={!st('ZOOM_OAUTH_CLIENT_SECRET')?.is_set}>
              Client Secret
            </Label>
            <div className="row nowrap" style={{ gap: 8 }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <PasswordInput
                  id="za-secret"
                  autoComplete="new-password"
                  placeholder={st('ZOOM_OAUTH_CLIENT_SECRET')?.is_set ? `Saved ${st('ZOOM_OAUTH_CLIENT_SECRET')?.preview} · empty keeps it` : 'App Credentials → Client Secret'}
                  value={f.ZOOM_OAUTH_CLIENT_SECRET}
                  onChange={(e) => set('ZOOM_OAUTH_CLIENT_SECRET', e.target.value)}
                />
              </div>
              <CopySavedKey k="ZOOM_OAUTH_CLIENT_SECRET" isSet={st('ZOOM_OAUTH_CLIENT_SECRET')?.is_set} />
            </div>
          </div>
          <div>
            <Label htmlFor="za-token" required={!st('ZOOM_WEBHOOK_SECRET')?.is_set}>
              Secret Token
            </Label>
            <div className="row nowrap" style={{ gap: 8 }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <PasswordInput
                  id="za-token"
                  autoComplete="new-password"
                  placeholder={st('ZOOM_WEBHOOK_SECRET')?.is_set ? `Saved ${st('ZOOM_WEBHOOK_SECRET')?.preview} · empty keeps it` : 'Features → Access → Secret Token'}
                  value={f.ZOOM_WEBHOOK_SECRET}
                  onChange={(e) => set('ZOOM_WEBHOOK_SECRET', e.target.value)}
                />
              </div>
              <CopySavedKey k="ZOOM_WEBHOOK_SECRET" isSet={st('ZOOM_WEBHOOK_SECRET')?.is_set} />
            </div>
          </div>
          <CopyUrl label="OAuth Redirect URL" url={ZOOM_REDIRECT_URL} hint="Paste in the Zoom app: OAuth Redirect URL and OAuth Allow List." />
          <CopyUrl label="Event notification endpoint URL" url={ZOOM_EVENT_URL} hint="Paste in the Zoom app: Features → Event Subscription, and as the Deauthorization Notification Endpoint URL." />
        </form>
      ) : (
        <div className="stack">
          <div className="int-guide">
            <b>Set up BizDock’s Zoom app (one time)</b>
            <ol>
              <li>Sign in at marketplace.zoom.us with tech@bizdock.in.</li>
              <li>Develop → Build App → General App, user-managed, named BizDock.</li>
              <li>OAuth Redirect URL and Allow List: the Redirect URL on the Keys tab.</li>
              <li>Scopes: user profile; meetings and webinars (view, create, update, delete); registrants; cloud recordings (view); reports.</li>
              <li>Features → Event Subscription: the Event URL on the Keys tab, events “All Recordings have completed” and “App deauthorized”.</li>
              <li>Copy the Client ID, Client Secret and the event Secret Token into the Keys tab and Save.</li>
              <li>Until Zoom publishes the app, only the tech@bizdock.in Zoom account can connect; after that, every client’s Connect with Zoom works.</li>
              <li>Cloud recordings and reports need a paid Zoom plan (Pro or higher) on the client’s Zoom account.</li>
            </ol>
          </div>
          <PromptBox title="Let Claude in Chrome create it" note="Sign in to Zoom yourself first, then paste this into Claude in Chrome." text={ZOOM_APP_PROMPT} />
        </div>
      )}
    </Drawer>
  )
}
