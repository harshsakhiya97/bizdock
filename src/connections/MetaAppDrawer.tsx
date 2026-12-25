import { useEffect, useState, type FormEvent } from 'react'
import { Button } from '@/components/Button'
import { Drawer } from '@/components/Drawer'
import { Label, PasswordInput, TextInput } from '@/components/Field'
import { CopySavedKey } from './CopySavedKey'
import { FormPromptTabs, PromptBox } from './PromptBox'
import { CopyUrl } from './ZoomAppDrawer'
import { META_APP_PROMPT, META_REDIRECT_URL, saveMetaApp, type MetaKey, type MetaKeyStatus } from './metaApp'

const TABS = [
  ['keys', 'Keys'],
  ['steps', 'Prompt & steps'],
] as const

/** Admin → System Connections → Meta app: BizDock's Meta app keys (every client's Social Media Tracker → Continue with Facebook) */
export function MetaAppDrawer({ open, status, onClose, onSaved }: { open: boolean; status: MetaKeyStatus[]; onClose: () => void; onSaved: (msg: string) => void }) {
  const [tab, setTab] = useState<'keys' | 'steps'>('keys')
  const [f, setF] = useState<Record<MetaKey, string>>({ META_SOCIAL_APP_ID: '', META_SOCIAL_APP_SECRET: '', META_SOCIAL_CONFIG_ID: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const st = (k: MetaKey) => status.find((s) => s.key === k)

  useEffect(() => {
    if (!open) return
    setTab('keys')
    setError(null)
    setF({ META_SOCIAL_APP_ID: st('META_SOCIAL_APP_ID')?.preview ?? '', META_SOCIAL_APP_SECRET: '', META_SOCIAL_CONFIG_ID: st('META_SOCIAL_CONFIG_ID')?.preview ?? '' })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    const missing = (['META_SOCIAL_APP_ID', 'META_SOCIAL_APP_SECRET'] as MetaKey[]).filter((k) => !f[k].trim() && !st(k)?.is_set)
    if (missing.length) return setError('Fill in the App ID and App Secret.')
    setBusy(true)
    setError(null)
    try {
      // an ID that didn't change isn't saved again
      const same = (k: MetaKey) => f[k].trim() === (st(k)?.preview ?? '')
      await saveMetaApp({
        META_SOCIAL_APP_ID: same('META_SOCIAL_APP_ID') ? '' : f.META_SOCIAL_APP_ID,
        META_SOCIAL_APP_SECRET: f.META_SOCIAL_APP_SECRET,
        META_SOCIAL_CONFIG_ID: same('META_SOCIAL_CONFIG_ID') ? '' : f.META_SOCIAL_CONFIG_ID,
      })
      onSaved('Meta app keys saved. Clients’ Social Media Tracker → Continue with Facebook uses them now.')
      onClose()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const set = (k: MetaKey, v: string) => setF((p) => ({ ...p, [k]: v }))

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="Meta app (Facebook pages & Instagram)"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <div className="foot-end">
            {error && <p className="err-text">{error}</p>}
            <Button type="submit" form="meta-app" disabled={busy}>
              {busy ? 'Saving…' : 'Save'}
            </Button>
          </div>
        </>
      }
    >
      <FormPromptTabs tabs={TABS} value={tab} onChange={setTab} />

      {tab === 'keys' ? (
        <form id="meta-app" onSubmit={onSubmit} className="form-grid mail-form">
          <div>
            <Label htmlFor="ma-id" required>
              App ID
            </Label>
            <TextInput id="ma-id" placeholder="4226204337511405" value={f.META_SOCIAL_APP_ID} onChange={(e) => set('META_SOCIAL_APP_ID', e.target.value)} />
          </div>
          <div>
            <Label htmlFor="ma-config">Configuration ID</Label>
            <TextInput id="ma-config" placeholder="BizDock Social – pages & IG" value={f.META_SOCIAL_CONFIG_ID} onChange={(e) => set('META_SOCIAL_CONFIG_ID', e.target.value)} />
          </div>
          <div className="span-2">
            <Label htmlFor="ma-secret" required={!st('META_SOCIAL_APP_SECRET')?.is_set}>
              App Secret
            </Label>
            <div className="row nowrap" style={{ gap: 8 }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <PasswordInput
                  id="ma-secret"
                  autoComplete="new-password"
                  placeholder={st('META_SOCIAL_APP_SECRET')?.is_set ? `Saved ${st('META_SOCIAL_APP_SECRET')?.preview} · empty keeps it` : 'App settings → Basic → App secret (Show)'}
                  value={f.META_SOCIAL_APP_SECRET}
                  onChange={(e) => set('META_SOCIAL_APP_SECRET', e.target.value)}
                />
              </div>
              <CopySavedKey k="META_SOCIAL_APP_SECRET" isSet={st('META_SOCIAL_APP_SECRET')?.is_set} />
            </div>
          </div>
          <CopyUrl label="Valid OAuth Redirect URI" url={META_REDIRECT_URL} hint="Facebook Login for Business → Settings → Valid OAuth Redirect URIs (already added on the BizDock app)." />
        </form>
      ) : (
        <div className="stack">
          <div className="int-guide">
            <b>BizDock’s Meta app for the Social Media Tracker</b>
            <ol>
              <li>developers.facebook.com → the BizDock app (also used for Meta Ads: only add to it).</li>
              <li>App settings → Basic: App ID and App Secret.</li>
              <li>Facebook Login for Business → Configurations → “BizDock Social – pages & IG”: its Configuration ID.</li>
              <li>Facebook Login for Business → Settings: the redirect URI on the Keys tab.</li>
              <li>Instagram connects through Facebook (Unified login): accounts linked to a client’s page or business portfolio. Threads, LinkedIn and X are read through each client’s Apify.</li>
              <li>Until Meta verifies the business and approves the permissions (App Review), only people with a role on the app can connect.</li>
            </ol>
          </div>
          <PromptBox title="Let Claude in Chrome check it" note="Sign in to Facebook yourself first, then paste this into Claude in Chrome." text={META_APP_PROMPT} />
        </div>
      )}
    </Drawer>
  )
}
