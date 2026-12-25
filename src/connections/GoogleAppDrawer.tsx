import { useEffect, useState, type FormEvent } from 'react'
import { Button } from '@/components/Button'
import { Drawer } from '@/components/Drawer'
import { Label, PasswordInput, TextInput } from '@/components/Field'
import { CopySavedKey } from './CopySavedKey'
import { FormPromptTabs, PromptBox } from './PromptBox'
import { CopyUrl } from './ZoomAppDrawer'
import { GOOGLE_APP_PROMPT, GOOGLE_REDIRECT_URL, YOUTUBE_REDIRECT_URL, saveGoogleApp, type GoogleKey, type GoogleKeyStatus } from './googleApp'

const TABS = [
  ['keys', 'Keys'],
  ['steps', 'Prompt & steps'],
] as const

/** Admin → System Connections → Google app: paste BizDock's Google app keys (every client's Connect Google Ads and Connect Google Drive) */
export function GoogleAppDrawer({
  open,
  status,
  onClose,
  onSaved,
}: {
  open: boolean
  status: GoogleKeyStatus[]
  onClose: () => void
  onSaved: (msg: string) => void
}) {
  const [tab, setTab] = useState<'keys' | 'steps'>('keys')
  const [f, setF] = useState<Record<GoogleKey, string>>({ GOOGLE_OAUTH_CLIENT_ID: '', GOOGLE_OAUTH_CLIENT_SECRET: '', YOUTUBE_API_KEY: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const st = (k: GoogleKey) => status.find((s) => s.key === k)

  useEffect(() => {
    if (!open) return
    setTab('keys')
    setError(null)
    setF({ GOOGLE_OAUTH_CLIENT_ID: st('GOOGLE_OAUTH_CLIENT_ID')?.preview ?? '', GOOGLE_OAUTH_CLIENT_SECRET: '', YOUTUBE_API_KEY: '' })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    const missing = (['GOOGLE_OAUTH_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_SECRET'] as GoogleKey[]).filter((k) => !f[k].trim() && !st(k)?.is_set)
    if (missing.length) return setError('Fill in the Client ID and Client Secret.')
    setBusy(true)
    setError(null)
    try {
      const id = f.GOOGLE_OAUTH_CLIENT_ID.trim()
      await saveGoogleApp({ ...f, GOOGLE_OAUTH_CLIENT_ID: id && id !== st('GOOGLE_OAUTH_CLIENT_ID')?.preview ? id : '' })
      onSaved('Google app keys saved. Clients’ Connect Google Ads, Connect Google Drive and Sign in with Google (YouTube) use them now.')
      onClose()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const set = (k: GoogleKey, v: string) => setF((p) => ({ ...p, [k]: v }))
  const saved = (k: GoogleKey, empty: string) => (st(k)?.is_set ? `Saved ${st(k)?.preview} · empty keeps it` : empty)

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="Google app (Google Ads, Google Drive & YouTube)"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <div className="foot-end">
            {error && <p className="err-text">{error}</p>}
            <Button type="submit" form="google-app" disabled={busy}>
              {busy ? 'Saving…' : 'Save'}
            </Button>
          </div>
        </>
      }
    >
      <FormPromptTabs tabs={TABS} value={tab} onChange={setTab} />

      {tab === 'keys' ? (
        <form id="google-app" onSubmit={onSubmit} className="form-grid mail-form">
          <div className="span-2">
            <Label htmlFor="ga-id" required>
              OAuth Client ID
            </Label>
            <TextInput id="ga-id" placeholder="…apps.googleusercontent.com" value={f.GOOGLE_OAUTH_CLIENT_ID} onChange={(e) => set('GOOGLE_OAUTH_CLIENT_ID', e.target.value)} />
          </div>
          <div className="span-2">
            <Label htmlFor="ga-secret" required={!st('GOOGLE_OAUTH_CLIENT_SECRET')?.is_set}>
              OAuth Client Secret
            </Label>
            <div className="row nowrap" style={{ gap: 8 }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <PasswordInput
                  id="ga-secret"
                  autoComplete="new-password"
                  placeholder={saved('GOOGLE_OAUTH_CLIENT_SECRET', 'Google Cloud → Clients → BizDock')}
                  value={f.GOOGLE_OAUTH_CLIENT_SECRET}
                  onChange={(e) => set('GOOGLE_OAUTH_CLIENT_SECRET', e.target.value)}
                />
              </div>
              <CopySavedKey k="GOOGLE_OAUTH_CLIENT_SECRET" isSet={st('GOOGLE_OAUTH_CLIENT_SECRET')?.is_set} />
            </div>
          </div>
          <div className="span-2">
            <Label htmlFor="ga-yt">YouTube API key</Label>
            <div className="row nowrap" style={{ gap: 8 }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <PasswordInput
                  id="ga-yt"
                  autoComplete="new-password"
                  placeholder={saved('YOUTUBE_API_KEY', 'Optional · Credentials → API key (YouTube Data API v3)')}
                  value={f.YOUTUBE_API_KEY}
                  onChange={(e) => set('YOUTUBE_API_KEY', e.target.value)}
                />
              </div>
              <CopySavedKey k="YOUTUBE_API_KEY" isSet={st('YOUTUBE_API_KEY')?.is_set} />
            </div>
          </div>
          <CopyUrl label="Authorized redirect URI" url={GOOGLE_REDIRECT_URL} hint="Paste in Google Cloud: Clients → BizDock (Web application) → Authorized redirect URIs." />
          <CopyUrl label="Authorized redirect URI (YouTube)" url={YOUTUBE_REDIRECT_URL} hint="Add it to the same client too: the Social Media Tracker’s Sign in with Google comes back here." />
        </form>
      ) : (
        <div className="stack">
          <div className="int-guide">
            <b>Set up BizDock’s Google app (one time)</b>
            <ol>
              <li>Sign in to Google with tech@bizdock.in.</li>
              <li>Google Cloud: project “BizDock” → enable the Google Ads API (it starts at Test access) and the Google Drive API.</li>
              <li>Google Cloud → Google Ads API → Overview → apply for Explorer access (live accounts, 2,880 operations a day), later Basic (needs brand verification).</li>
              <li>OAuth consent screen: External, BizDock, bizdock.in with the privacy policy and terms links, scopes …/auth/adwords and …/auth/drive. Audience: In production (Testing logins expire after 7 days).</li>
              <li>Clients → OAuth client (Web application) with the redirect URI on the Keys tab. Copy the Client ID and Secret into the Keys tab and Save (no developer token).</li>
              <li>Verify bizdock.in in Google Search Console, then submit the consent screen for Google’s verification.</li>
              <li>YouTube (Social Media Tracker): enable YouTube Data API v3 and YouTube Analytics API, add the scopes …/auth/youtube.readonly and …/auth/yt-analytics.readonly, add the YouTube redirect URI to the client, and make an API key for YouTube Data API v3.</li>
              <li>Until Google verifies the app, clients see an “unverified app” warning (Advanced → Go to BizDock) and only 100 Google logins can connect.</li>
            </ol>
          </div>
          <PromptBox title="Let Claude in Chrome set it up" note="Sign in to Google yourself first, then paste this into Claude in Chrome." text={GOOGLE_APP_PROMPT} />
        </div>
      )}
    </Drawer>
  )
}
