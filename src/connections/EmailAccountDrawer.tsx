import { useEffect, useState, type FormEvent } from 'react'
import { CircleAlert } from 'lucide-react'
import { Button } from '@/components/Button'
import { Drawer } from '@/components/Drawer'
import { Hint, Label, PasswordInput, TextArea, TextInput } from '@/components/Field'
import { SearchSelect } from '@/components/SearchSelect'
import { saveAccount, type AccountForm, type MailAccount } from '@/mail/api'
import { MAIL_PROVIDERS, guessProvider, providerOf, serversFor, type MailProviderId } from './mailProviders'
import { FormPromptTabs, PromptBox } from './PromptBox'

const TABS = [
  ['keys', 'Keys'],
  ['steps', 'Prompt & steps'],
] as const

const blank = (): AccountForm => ({
  provider: 'cpanel',
  email: '',
  display_name: '',
  username: '',
  password: '',
  imap_host: '',
  imap_port: 993,
  smtp_host: '',
  smtp_port: 465,
  signature: '',
})

/** System Connections → Email → Add mailbox / Settings (right-side panel: Keys and Prompt & steps).
 *  Pick the mail service (cPanel, Gmail, Zoho, Yahoo, other): its servers are filled in and its own steps shown. */
export function EmailAccountDrawer({
  open,
  account,
  onClose,
  onSaved,
}: {
  open: boolean
  account: MailAccount | null
  onClose: () => void
  onSaved: (msg: string) => void
}) {
  const [tab, setTab] = useState<'keys' | 'steps'>('keys')
  const [f, setF] = useState<AccountForm>(blank)
  // the service was picked by hand (typing the email doesn't change it any more)
  const [picked, setPicked] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open) return
    setTab('keys')
    setError(null)
    setPicked(!!account)
    setF(
      account
        ? {
            id: account.id,
            provider: (account.provider as MailProviderId) ?? 'cpanel',
            email: account.email,
            display_name: account.display_name ?? '',
            username: account.username,
            password: '',
            imap_host: account.imap_host,
            imap_port: account.imap_port,
            smtp_host: account.smtp_host,
            smtp_port: account.smtp_port,
            signature: account.signature ?? '',
          }
        : blank(),
    )
  }, [open, account])

  const provider = providerOf(f.provider)
  const set = <K extends keyof AccountForm>(k: K, v: AccountForm[K]) => setF((p) => ({ ...p, [k]: v }))

  /** a service: its servers and ports */
  function pickProvider(id: MailProviderId) {
    setPicked(true)
    setF((p) => ({ ...p, provider: id, ...serversFor(providerOf(id), p.email) }))
  }

  /** typing the email: username follows it; the service is guessed (gmail.com → Gmail …) until one is picked by hand */
  function onEmail(v: string) {
    setF((p) => {
      const email = v.trim().toLowerCase()
      const id = picked ? p.provider : guessProvider(email)
      const prev = serversFor(providerOf(p.provider), p.email)
      const next = serversFor(providerOf(id), email)
      return {
        ...p,
        email: v,
        provider: id,
        username: !p.username || p.username === p.email.trim().toLowerCase() ? email : p.username,
        // servers still as filled in (not typed by hand) follow the email / service
        imap_host: !p.imap_host || p.imap_host === prev.imap_host ? next.imap_host : p.imap_host,
        smtp_host: !p.smtp_host || p.smtp_host === prev.smtp_host ? next.smtp_host : p.smtp_host,
        imap_port: p.imap_port === prev.imap_port ? next.imap_port : p.imap_port,
        smtp_port: p.smtp_port === prev.smtp_port ? next.smtp_port : p.smtp_port,
      }
    })
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    if (provider.unsupported) return setError('This service can’t be connected with a password yet.')
    if (!f.email.trim()) return setError('Enter the mailbox email.')
    if (!account && !f.password) return setError('Enter the mailbox password.')
    setBusy(true)
    setError(null)
    try {
      // Google shows app passwords in groups of four: the spaces aren't part of it
      const password = provider.id === 'gmail' ? f.password.replace(/\s+/g, '') : f.password
      const r = await saveAccount({ ...f, email: f.email.trim().toLowerCase(), password })
      onSaved(
        r.sync_error
          ? `${r.account.email} saved, but bringing in mail failed: ${r.sync_error}`
          : `${r.account.email} connected${r.added ? ` · ${r.added} emails brought in` : ''}.`,
      )
      onClose()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={account ? `Email · ${account.email}` : 'Add mailbox'}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <div className="foot-end">
            {error && <p className="err-text">{error}</p>}
            <Button type="submit" form="mail-account" disabled={busy || !!provider.unsupported}>
              {busy ? 'Checking…' : account ? 'Save' : 'Connect'}
            </Button>
          </div>
        </>
      }
    >
      <FormPromptTabs tabs={TABS} value={tab} onChange={setTab} />

      {tab === 'keys' ? (
        <form id="mail-account" onSubmit={onSubmit} className="form-grid mail-form">
          <div>
            <Label htmlFor="ma-email" required>
              Email
            </Label>
            <TextInput
              id="ma-email"
              type="email"
              placeholder="support@bizdock.in or name@gmail.com"
              value={f.email}
              onChange={(e) => onEmail(e.target.value)}
              disabled={!!account}
            />
          </div>
          <div>
            <Label htmlFor="ma-name">Sender name</Label>
            <TextInput id="ma-name" placeholder="BizDock Support" value={f.display_name} onChange={(e) => set('display_name', e.target.value)} />
            <Hint>Shown as “From”.</Hint>
          </div>
          <div>
            <Label htmlFor="ma-user" required>
              Username
            </Label>
            <TextInput id="ma-user" value={f.username} onChange={(e) => set('username', e.target.value)} />
            <Hint>Usually the full email.</Hint>
          </div>
          <div>
            <Label htmlFor="ma-pass" required={!account}>
              {provider.id === 'gmail' || provider.id === 'yahoo' ? 'App password' : 'Password'}
            </Label>
            <PasswordInput
              id="ma-pass"
              autoComplete="new-password"
              placeholder={account ? 'Leave empty to keep the saved password' : provider.id === 'gmail' ? 'xxxx xxxx xxxx xxxx' : 'Mailbox password'}
              value={f.password}
              onChange={(e) => set('password', e.target.value)}
            />
            <Hint>
              {provider.passwordHint}{' '}
              {provider.steps.length > 0 && (
                <button type="button" className="link-btn" onClick={() => setTab('steps')}>
                  How to get it
                </button>
              )}
            </Hint>
          </div>
          <div>
            <Label htmlFor="ma-provider" required>
              Mail service
            </Label>
            <SearchSelect
              id="ma-provider"
              value={f.provider}
              onChange={(v) => v && pickProvider(v as MailProviderId)}
              options={MAIL_PROVIDERS.map((p) => ({ value: p.id, label: p.label }))}
              searchPlaceholder="Search services"
            />
          </div>
          {/* the service sits alone on its row (half width) */}
          <div />

          {provider.unsupported ? (
            <div className="int-err span-2" style={{ alignItems: 'flex-start' }}>
              <CircleAlert size={15} style={{ flexShrink: 0, marginTop: 2 }} /> {provider.unsupported}
            </div>
          ) : (
            <>
              <div>
                <Label htmlFor="ma-imap" required>
                  Incoming server (IMAP)
                </Label>
                <TextInput id="ma-imap" placeholder="mail.yourdomain.com" value={f.imap_host} onChange={(e) => set('imap_host', e.target.value)} />
              </div>
              <div>
                <Label htmlFor="ma-imap-port" required>
                  IMAP port
                </Label>
                <TextInput
                  id="ma-imap-port"
                  inputMode="numeric"
                  value={String(f.imap_port)}
                  onChange={(e) => set('imap_port', Number(e.target.value.replace(/\D/g, '')) || 0)}
                />
              </div>
              <div>
                <Label htmlFor="ma-smtp" required>
                  Outgoing server (SMTP)
                </Label>
                <TextInput id="ma-smtp" placeholder="mail.yourdomain.com" value={f.smtp_host} onChange={(e) => set('smtp_host', e.target.value)} />
              </div>
              <div>
                <Label htmlFor="ma-smtp-port" required>
                  SMTP port
                </Label>
                <TextInput
                  id="ma-smtp-port"
                  inputMode="numeric"
                  value={String(f.smtp_port)}
                  onChange={(e) => set('smtp_port', Number(e.target.value.replace(/\D/g, '')) || 0)}
                />
                <Hint>Use the SSL ports: IMAP 993, SMTP 465.</Hint>
              </div>
              <div className="span-2">
                <Label htmlFor="ma-sig">Signature</Label>
                <TextArea
                  id="ma-sig"
                  rows={4}
                  placeholder={'Regards,\nTeam BizDock\nbizdock.in'}
                  value={f.signature}
                  onChange={(e) => set('signature', e.target.value)}
                />
                <Hint>Added under every email sent from this mailbox.</Hint>
              </div>
            </>
          )}
        </form>
      ) : provider.unsupported ? (
        <div className="int-err" style={{ alignItems: 'flex-start' }}>
          <CircleAlert size={15} style={{ flexShrink: 0, marginTop: 2 }} /> {provider.unsupported}
        </div>
      ) : (
        <div className="stack">
          <div className="int-guide">
            <b>{provider.label}: how to connect</b>
            <ol>
              {provider.steps.map((s, i) => (
                <li key={i}>{s}</li>
              ))}
              <li>Fill in the Keys tab and press Connect. The latest 30 emails come in straight away, then new ones every 2 minutes.</li>
            </ol>
          </div>
          <PromptBox
            title="Let Claude in Chrome do it"
            note="Paste this into Claude in Chrome. It stops whenever a password or code is needed, so you type those yourself."
            text={provider.prompt(f.email.trim().toLowerCase())}
          />
        </div>
      )}
    </Drawer>
  )
}
