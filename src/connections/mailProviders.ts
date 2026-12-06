/** The mail services a mailbox can be on: the server settings they use and how to get a password BizDock can log in with. */
export type MailProviderId = 'cpanel' | 'gmail' | 'zoho' | 'zoho_in' | 'yahoo' | 'outlook' | 'other'

export type MailProvider = {
  id: MailProviderId
  label: string
  /** fixed servers (cPanel / other: worked out from the email's domain) */
  imap_host?: string
  smtp_host?: string
  imap_port: number
  smtp_port: number
  /** what to type in the Password box */
  passwordHint: string
  /** can't be connected with a password (needs a sign-in with the service) */
  unsupported?: string
  steps: string[]
  prompt: (email: string) => string
}

export const MAIL_PROVIDERS: MailProvider[] = [
  {
    id: 'cpanel',
    label: 'cPanel / own domain',
    imap_port: 993,
    smtp_port: 465,
    passwordHint: 'The mailbox password.',
    steps: [
      'GoDaddy → My Products → Web Hosting → cPanel Admin (or your host’s cPanel).',
      'Email → Email Accounts → find the mailbox → Connect Devices.',
      'Under Secure SSL/TLS Settings: Username (the full email), Incoming server + IMAP port (usually mail.yourdomain · 993), Outgoing server + SMTP port (usually 465).',
      'Don’t know the password? Email Accounts → Manage → Security → set a new one (then update it on phones / Outlook that use it).',
      'The server name must exist in DNS: if Connect says “server name not found”, add an A record “mail” pointing to the hosting server’s IP.',
    ],
    prompt: (email) => `Open my cPanel (GoDaddy → My Products → Web Hosting → cPanel Admin) and go to Email → Email Accounts.
Find the mailbox ${email || 'support@yourdomain.com'}, click "Connect Devices" next to it, and from "Mail Client Manual Settings" → "Secure SSL/TLS Settings (Recommended)" tell me:
1. Username
2. Incoming server and its IMAP port
3. Outgoing server and its SMTP port
Don't change anything and don't reset the password. If I don't know the mailbox password, show me where "Manage" → "Security" lets me set a new one, but don't set it yourself.`,
  },
  {
    id: 'gmail',
    label: 'Gmail / Google Workspace',
    imap_host: 'imap.gmail.com',
    smtp_host: 'smtp.gmail.com',
    imap_port: 993,
    smtp_port: 465,
    passwordHint: 'Google App Password, not the Gmail one.',
    steps: [
      'Sign in to the Gmail / Google Workspace account in Chrome.',
      '2-Step Verification must be on: myaccount.google.com → Security → 2-Step Verification.',
      'Open myaccount.google.com/apppasswords, type a name like “BizDock” and press Create.',
      'Copy the 16-letter password Google shows (spaces don’t matter) into Password here.',
      'Google Workspace: if App passwords is missing, the Workspace admin has to allow it (Admin console → Security → Less secure apps / App passwords).',
    ],
    prompt: (email) => `In Chrome, make sure I'm signed in to Google as ${email || 'the Gmail account'}.
1. Open https://myaccount.google.com/security and tell me whether 2-Step Verification is on. If it's off, stop and tell me (I'll turn it on myself).
2. Open https://myaccount.google.com/apppasswords. If Google asks for my password or a code, stop and let me type it.
3. Create an app password named "BizDock" and show it to me so I can copy it.
Don't change any other setting.`,
  },
  {
    id: 'zoho_in',
    label: 'Zoho Mail (India · zoho.in)',
    imap_host: 'imappro.zoho.in',
    smtp_host: 'smtppro.zoho.in',
    imap_port: 993,
    smtp_port: 465,
    passwordHint: 'Zoho password or App Password.',
    steps: [
      'Zoho Mail → Settings → Mail Accounts → IMAP: tick IMAP Access and save.',
      'With 2-factor login on: accounts.zoho.in → Security → App Passwords → Generate (name it BizDock).',
      'Personal (free) Zoho accounts use imap.zoho.in / smtp.zoho.in: change the servers on the Keys tab.',
    ],
    prompt: (email) => `In Chrome, signed in to Zoho as ${email || 'the Zoho account'}:
1. Open Zoho Mail → Settings → Mail Accounts → IMAP and turn on "IMAP Access" if it's off, then save.
2. Open https://accounts.zoho.in → Security → App Passwords and create one named "BizDock". Show it to me.
If Zoho asks for my password or a code, stop and let me type it. Don't change anything else.`,
  },
  {
    id: 'zoho',
    label: 'Zoho Mail (zoho.com)',
    imap_host: 'imappro.zoho.com',
    smtp_host: 'smtppro.zoho.com',
    imap_port: 993,
    smtp_port: 465,
    passwordHint: 'Zoho password or App Password.',
    steps: [
      'Zoho Mail → Settings → Mail Accounts → IMAP: tick IMAP Access and save.',
      'With 2-factor login on: accounts.zoho.com → Security → App Passwords → Generate (name it BizDock).',
      'Personal (free) Zoho accounts use imap.zoho.com / smtp.zoho.com: change the servers on the Keys tab.',
    ],
    prompt: (email) => `In Chrome, signed in to Zoho as ${email || 'the Zoho account'}:
1. Open Zoho Mail → Settings → Mail Accounts → IMAP and turn on "IMAP Access" if it's off, then save.
2. Open https://accounts.zoho.com → Security → App Passwords and create one named "BizDock". Show it to me.
If Zoho asks for my password or a code, stop and let me type it. Don't change anything else.`,
  },
  {
    id: 'yahoo',
    label: 'Yahoo Mail',
    imap_host: 'imap.mail.yahoo.com',
    smtp_host: 'smtp.mail.yahoo.com',
    imap_port: 993,
    smtp_port: 465,
    passwordHint: 'Yahoo App Password.',
    steps: [
      'login.yahoo.com → Account info → Account security.',
      'Generate app password → name it BizDock → Generate.',
      'Copy it into Password here.',
    ],
    prompt: (email) => `In Chrome, signed in to Yahoo as ${email || 'the Yahoo account'}: open Account info → Account security → "Generate app password", name it "BizDock" and show it to me. If Yahoo asks for my password or a code, stop and let me type it. Don't change anything else.`,
  },
  {
    id: 'outlook',
    label: 'Outlook / Hotmail / Microsoft 365',
    imap_host: 'outlook.office365.com',
    smtp_host: 'smtp.office365.com',
    imap_port: 993,
    smtp_port: 587,
    passwordHint: '',
    unsupported:
      'Microsoft no longer lets apps log in to Outlook / Hotmail / Microsoft 365 mailboxes with a password — it needs a “Sign in with Microsoft” connection, which BizDock doesn’t have yet. For now, forward this mailbox to a cPanel / Gmail mailbox and connect that one.',
    steps: [],
    prompt: () => '',
  },
  {
    id: 'other',
    label: 'Other (enter the servers yourself)',
    imap_port: 993,
    smtp_port: 465,
    passwordHint: 'Mailbox or app password.',
    steps: [
      'Find the IMAP and SMTP settings in your mail service’s help pages (search “<service> IMAP settings”).',
      'Use the SSL ports: IMAP 993 and SMTP 465. Port 587 can’t be used from BizDock’s server.',
      'If the service has 2-step login, it usually needs an App Password instead of the normal password.',
    ],
    prompt: (email) => `Find the IMAP and SMTP server settings for the mailbox ${email || '(the email)'}: incoming (IMAP) server and SSL port, outgoing (SMTP) server and SSL port (465 if it has one), and whether it needs an app password. Look in the mail service's own help pages. Don't change anything in my accounts.`,
  },
]

export const providerOf = (id: string | null | undefined) => MAIL_PROVIDERS.find((p) => p.id === id) ?? MAIL_PROVIDERS[0]

/** a guess from the email address */
export function guessProvider(email: string): MailProviderId {
  const d = email.trim().toLowerCase().split('@')[1] ?? ''
  if (/^(gmail|googlemail)\.com$/.test(d)) return 'gmail'
  if (/^(outlook|hotmail|live|msn)\.[a-z.]+$/.test(d)) return 'outlook'
  if (/^(yahoo|ymail|rocketmail)\.[a-z.]+$/.test(d)) return 'yahoo'
  if (/^zoho(mail)?\.in$/.test(d)) return 'zoho_in'
  if (/^zoho(mail)?\.com$/.test(d)) return 'zoho'
  return 'cpanel'
}

/** the servers to show for a provider and email */
export function serversFor(p: MailProvider, email: string) {
  const d = email.trim().toLowerCase().split('@')[1] ?? ''
  return {
    imap_host: p.imap_host ?? (d && p.id === 'cpanel' ? `mail.${d}` : ''),
    smtp_host: p.smtp_host ?? (d && p.id === 'cpanel' ? `mail.${d}` : ''),
    imap_port: p.imap_port,
    smtp_port: p.smtp_port,
  }
}
