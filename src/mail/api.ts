import { supabase } from '@/lib/supabase'

/** the sidebar's unread count listens for this */
export const MAIL_CHANGED = 'bizdock:mail-changed'

export type MailAccount = {
  id: string
  /** cpanel · gmail · zoho · zoho_in · yahoo · other */
  provider: string
  email: string
  display_name: string | null
  username: string
  imap_host: string
  imap_port: number
  smtp_host: string
  smtp_port: number
  signature: string | null
  is_enabled: boolean
  status: 'connected' | 'error'
  last_error: string | null
  last_synced_at: string | null
  created_at: string
}

export type MailThread = {
  id: string
  account_id: string
  subject: string | null
  participants: string | null
  snippet: string | null
  last_message_at: string
  message_count: number
  unread_count: number
  has_inbox: boolean
  has_sent: boolean
  has_attachments: boolean
}

export type Addr = { name: string; address: string }
export type MailAttachment = { name: string; type: string; size: number; path: string | null; cid?: string | null }

export type MailMessage = {
  id: string
  account_id: string
  thread_id: string
  folder: 'inbox' | 'sent'
  message_id: string | null
  from_name: string | null
  from_email: string | null
  to_list: Addr[]
  cc_list: Addr[]
  bcc_list: Addr[]
  reply_to: string | null
  subject: string | null
  text_body: string | null
  html_body: string | null
  sent_at: string
  is_read: boolean
  attachments: MailAttachment[]
}

export type AccountForm = {
  id?: string
  provider: string
  email: string
  display_name: string
  username: string
  password: string
  imap_host: string
  imap_port: number
  smtp_host: string
  smtp_port: number
  signature: string
}

export type OutFile = { name: string; type: string; data: string; size: number }

/** calls the `mailbox` edge function; its { error } comes back as the message */
async function mailbox<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke('mailbox', { body })
  if (error) {
    const ctx = (error as { context?: Response }).context
    const msg = ctx ? await ctx.json().then((j) => j?.error).catch(() => null) : null
    throw new Error(msg || error.message)
  }
  if (data?.error) throw new Error(data.error)
  return data as T
}

// ---------- mailboxes (System Connections → Email) ----------
export async function listAccounts() {
  const { data, error } = await supabase.from('admin_mail_accounts').select('*').order('created_at')
  if (error) throw new Error(error.message)
  return (data ?? []) as MailAccount[]
}

/** tests IMAP + SMTP, saves, and brings in the latest mail */
export const saveAccount = (f: AccountForm) =>
  mailbox<{ account: MailAccount; added: number; sync_error: string | null }>({ action: 'save', ...f })

export const testAccount = (id: string) => mailbox<{ ok: true }>({ action: 'test', id })

export async function setAccountEnabled(id: string, is_enabled: boolean) {
  const { error } = await supabase.from('admin_mail_accounts').update({ is_enabled }).eq('id', id)
  if (error) throw new Error(error.message)
}

/** removes the mailbox from BizDock (with its copied mail); the mail on the server isn't touched */
export async function removeAccount(id: string) {
  const { error } = await supabase.from('admin_mail_accounts').delete().eq('id', id)
  if (error) throw new Error(error.message)
}

export const syncMail = (accountId?: string) =>
  mailbox<{ accounts: { id: string; email: string; added?: number; error?: string }[] }>({ action: 'sync', account_id: accountId })

// ---------- mail ----------
export async function listThreads(opts: { folder: 'inbox' | 'sent'; accountId: string | null; unread: boolean; search: string }) {
  let q = supabase
    .from('admin_mail_threads')
    .select('*')
    .gt('message_count', 0)
    .eq(opts.folder === 'inbox' ? 'has_inbox' : 'has_sent', true)
    .order('last_message_at', { ascending: false })
    .limit(1000)
  if (opts.accountId) q = q.eq('account_id', opts.accountId)
  if (opts.unread) q = q.gt('unread_count', 0)
  const s = opts.search.trim().replace(/[%,()]/g, ' ')
  if (s) q = q.or(`subject.ilike.%${s}%,participants.ilike.%${s}%,snippet.ilike.%${s}%`)
  const { data, error } = await q
  if (error) throw new Error(error.message)
  return (data ?? []) as MailThread[]
}

export async function getThread(id: string) {
  const [{ data: t, error: te }, { data: m, error: me }] = await Promise.all([
    supabase.from('admin_mail_threads').select('*').eq('id', id).maybeSingle(),
    supabase.from('admin_mail_messages').select('*').eq('thread_id', id).order('sent_at'),
  ])
  if (te || me) throw new Error((te ?? me)!.message)
  return { thread: t as MailThread | null, messages: (m ?? []) as MailMessage[] }
}

export const markThreadRead = (threadId: string) => mailbox<{ ok: true }>({ action: 'read', thread_id: threadId })

/** unread conversations per mailbox (left menu of Email) */
export async function unreadByAccount() {
  const { data, error } = await supabase.from('admin_mail_threads').select('account_id, unread_count').gt('unread_count', 0).limit(5000)
  if (error) throw new Error(error.message)
  const out: Record<string, number> = {}
  for (const r of (data ?? []) as { account_id: string }[]) out[r.account_id] = (out[r.account_id] ?? 0) + 1
  return out
}

/** To / Cc / Bcc suggestions: people already in the mail, most used first */
export type Contact = { name: string | null; address: string; uses: number }
export async function searchContacts(q: string) {
  const { data, error } = await supabase.rpc('admin_mail_contacts', { p_q: q })
  if (error) throw new Error(error.message)
  return (data ?? []) as Contact[]
}

export async function unreadCount() {
  const { data } = await supabase.rpc('admin_mail_unread')
  return Number(data ?? 0)
}

export const sendMail = (input: {
  account_id: string
  to: string
  cc?: string
  bcc?: string
  subject: string
  text: string
  /** the formatted message (pictures in it as cid: references to `attachments` with a cid) */
  html?: string
  /** add the mailbox's signature */
  signature?: boolean
  reply_to?: string
  forward_of?: string
  attachments?: (OutFile & { cid?: string })[]
  /** schedule send: when (ISO); empty = now */
  send_at?: string
}) =>
  mailbox<{ thread_id?: string; note?: string | null; scheduled?: boolean; send_at?: string }>({
    action: 'send',
    ...input,
    attachments: (input.attachments ?? []).map(({ name, type, data, cid }) => ({ name, type, data, cid })),
  })

// ---------- scheduled emails ----------
export type ScheduledMail = {
  id: string
  account_id: string
  send_at: string
  status: 'pending' | 'sending' | 'sent' | 'failed' | 'cancelled'
  error: string | null
  to_text: string
  subject: string | null
  snippet: string | null
  created_at: string
}

export async function listScheduled() {
  const { data, error } = await supabase
    .from('admin_mail_outbox')
    .select('id, account_id, send_at, status, error, to_text, subject, snippet, created_at')
    .in('status', ['pending', 'sending', 'failed'])
    .order('send_at')
    .limit(500)
  if (error) throw new Error(error.message)
  return (data ?? []) as ScheduledMail[]
}

/** cancel a scheduled email (it isn't sent) */
export async function cancelScheduled(id: string) {
  const { error } = await supabase.from('admin_mail_outbox').update({ status: 'cancelled' }).eq('id', id).in('status', ['pending', 'failed'])
  if (error) throw new Error(error.message)
}

/** a short-lived link to open / download a copied attachment */
export async function attachmentUrl(path: string, download?: string) {
  const { data, error } = await supabase.storage.from('admin-mail').createSignedUrl(path, 600, download ? { download } : undefined)
  if (error) throw new Error(error.message)
  return data.signedUrl
}

export function readFileB64(file: File): Promise<OutFile> {
  return new Promise((res, rej) => {
    const r = new FileReader()
    r.onload = () => res({ name: file.name, type: file.type, size: file.size, data: String(r.result).split(',')[1] ?? '' })
    r.onerror = () => rej(new Error(`Couldn't read ${file.name}.`))
    r.readAsDataURL(file)
  })
}

// ---------- display ----------
export const accountLabel = (a: Pick<MailAccount, 'email' | 'display_name'>) =>
  a.display_name ? `${a.display_name} · ${a.email}` : a.email

export const addrText = (a: Addr) => (a.name ? `${a.name} <${a.address}>` : a.address)

export function shortWhen(iso: string) {
  const d = new Date(iso)
  const now = new Date()
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })
  if (d.getFullYear() === now.getFullYear()) return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
}

export const fullWhen = (iso: string) =>
  new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })

export function sizeText(n: number) {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

export const ago = (iso: string | null) => {
  if (!iso) return 'never'
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  return `${Math.floor(s / 86400)} d ago`
}
