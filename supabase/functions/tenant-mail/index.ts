// tenant-mail: a client workspace's Email (side menu → Email; System Connections → Email).
// A mailbox is an integrations row (provider 'email'):
//   config.kind 'gmail'  — connected with Sign in with Gmail (google-oauth, kind 'gmail'); its login in google_oauth_tokens;
//                          read / sent / mark read / archive / labels through the Gmail API (scope gmail.modify)
//   config.kind 'custom' — any other mailbox: IMAP (993) brings mail in, SMTP (465) sends; password in tenant_mail_secrets
// Mail is copied into tenant_mail_threads / tenant_mail_messages (Gmail labels in tenant_mail_labels); nothing is ever
// deleted on the mail server.
//
//   POST { action: 'save', tenant_id, id?, provider, email, display_name, username, password?, imap_host, imap_port,
//          smtp_host, smtp_port, signature }                       Custom: tests IMAP + SMTP, saves only when both work
//   POST { action: 'settings', integration_id, display_name?, signature? }   name / signature of any mailbox
//   POST { action: 'test', integration_id }
//   POST { action: 'sync', integration_id }                         new mail now
//   POST { action: 'send', integration_id, to, cc?, bcc?, subject, text, html?, reply_to?: message id,
//          forward_of?: message id, attachments?: [{ name, type, data (base64), cid? }] }
//   POST { action: 'read', thread_id, read?: true|false }           mark read / unread (here and in the mailbox)
//   POST { action: 'archive', thread_id, archived?: true|false }     archive / move back to Inbox
//   POST { action: 'star', thread_id, starred?: true|false }
//   POST { action: 'label', thread_id, add?: label ids, remove?: label ids }   Gmail labels
//   POST { action: 'labels', integration_id }                       Gmail's labels again
//   POST { action: 'attachment', message_id, index }                 → { url } to download an attachment
//
// Who: members who can open the mailbox (Access Control → Email; a personal mailbox only its owner); adding a Custom
// mailbox needs Settings & integrations. The cron tenant-mail calls { action: 'sync' } with x-cron-secret every 2 minutes.
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2.49.4'
import { ImapFlow } from 'npm:imapflow@1.7.8'
import nodemailer from 'npm:nodemailer@6.10.1'
import MailComposer from 'npm:nodemailer@6.10.1/lib/mail-composer/index.js'
import PostalMime from 'npm:postal-mime@2.7.6'
import { Buffer } from 'node:buffer'
import { googleToken } from '../_shared/google.ts'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
const fail = (message: string, status = 400) => json({ error: message }, status)

const BUCKET = 'tenant-mail'
const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me'
/** first look at a mailbox: this many of its latest messages (inbox and sent) */
const FIRST_SYNC = 40
/** most new messages per mailbox in one run (the rest come next run) */
const PER_RUN = 40
/** attachments bigger than this aren't copied (the mail still shows them by name) */
const MAX_ATTACHMENT = 10 * 1024 * 1024

type Box = {
  id: string
  tenant_id: string
  status: string
  owner_member_id: string | null
  config: {
    kind: 'gmail' | 'custom'
    provider?: string
    email: string
    display_name?: string
    username?: string
    imap_host?: string
    imap_port?: number
    smtp_host?: string
    smtp_port?: number
    signature?: string
    demo?: string
    // Gmail: where the last run stopped; custom: per folder { validity, uid, path }
    history_id?: string
    sync?: Record<string, { validity?: string; uid?: number; path?: string }>
    last_synced_at?: string
  }
}
type Conn = { username: string; imap_host: string; imap_port: number; smtp_host: string; smtp_port: number; password: string }
type Addr = { name: string; address: string }
type Att = { name: string; type: string; size: number; path: string | null; cid?: string | null }

// ---------- helpers ----------
const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim()
function snippetOf(text?: string | null, html?: string | null) {
  const t = text?.trim()
    ? text
    : (html ?? '')
        .replace(/<(style|script)[\s\S]*?<\/\1>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/g, ' ')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
  const lines = (t ?? '').split('\n').filter((l) => !l.trim().startsWith('>'))
  return clean(lines.join(' ')).slice(0, 180)
}
const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const ids = (s: string | null | undefined) => (s ?? '').match(/<[^>]+>/g) ?? []
const addrs = (list: unknown): Addr[] =>
  ((list ?? []) as { name?: string; address?: string; group?: { name?: string; address?: string }[] }[])
    .flatMap((a) => (a.group ? a.group : [a]))
    .filter((a) => a.address)
    .map((a) => ({ name: clean(a.name), address: String(a.address).toLowerCase() }))
const splitList = (s: unknown) =>
  String(s ?? '')
    .split(/[,;\n]/)
    .map((x) => x.trim())
    .filter(Boolean)
const isEmail = (s: string) => /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(s.replace(/^.*<(.+)>$/, '$1'))
const safeName = (s: string) => s.replace(/[^\w.\- ]+/g, '_').slice(-120) || 'file'
const b64url = (u: Uint8Array) => {
  let s = ''
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000))
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
const unb64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))
const toAddr = (x: string) => {
  const m = x.match(/^\s*"?([^"<]*)"?\s*<(.+)>\s*$/)
  return m ? { name: m[1].trim(), address: m[2].toLowerCase() } : { name: '', address: x.toLowerCase() }
}

async function storeAttachments(admin: SupabaseClient, boxId: string, key: string, list: { filename?: string | null; mimeType?: string; content: ArrayBuffer | Uint8Array | string; contentId?: string }[]) {
  const out: Att[] = []
  for (const [i, f] of list.entries()) {
    const body = typeof f.content === 'string' ? new TextEncoder().encode(f.content) : f.content instanceof Uint8Array ? f.content : new Uint8Array(f.content)
    const name = f.filename || `attachment-${i + 1}`
    const type = f.mimeType || 'application/octet-stream'
    let path: string | null = null
    if (body.byteLength <= MAX_ATTACHMENT) {
      const p = `${boxId}/${key}/${i}-${safeName(name)}`
      const { error } = await admin.storage.from(BUCKET).upload(p, body, { contentType: type, upsert: true })
      if (!error) path = p
    }
    out.push({ name, type, size: body.byteLength, path, cid: f.contentId ? f.contentId.replace(/^<|>$/g, '') : null })
  }
  return out
}

/** the lead a conversation is with: a lead of the workspace with one of these addresses */
async function leadFor(admin: SupabaseClient, tenantId: string, emails: string[]) {
  const list = [...new Set(emails.map((e) => e.toLowerCase()).filter(Boolean))].slice(0, 20)
  if (!list.length) return null
  const { data } = await admin.from('leads').select('id').eq('tenant_id', tenantId).in('email', list).order('created_at', { ascending: false }).limit(1)
  return (data?.[0]?.id as string | undefined) ?? null
}

/** the conversation a message belongs to: Gmail's thread, else one holding a message it answers, else a new one */
async function threadFor(admin: SupabaseClient, b: Box, extThread: string | null, refs: string[], subject: string, participants: string, at: string, emails: string[]) {
  if (extThread) {
    const { data } = await admin.from('tenant_mail_threads').select('id').eq('integration_id', b.id).eq('ext_thread_id', extThread).maybeSingle()
    if (data) return { id: data.id as string, isNew: false }
  } else if (refs.length) {
    const { data } = await admin.from('tenant_mail_messages').select('thread_id').eq('integration_id', b.id).in('message_id', refs.slice(-50)).limit(1)
    if (data?.[0]) return { id: data[0].thread_id as string, isNew: false }
  }
  const lead = await leadFor(admin, b.tenant_id, emails)
  const { data, error } = await admin
    .from('tenant_mail_threads')
    .insert({ tenant_id: b.tenant_id, integration_id: b.id, ext_thread_id: extThread, subject: subject || null, participants, last_message_at: at, lead_id: lead })
    .select('id')
    .single()
  if (error) {
    // another run made it first
    if (extThread) {
      const { data: again } = await admin.from('tenant_mail_threads').select('id').eq('integration_id', b.id).eq('ext_thread_id', extThread).maybeSingle()
      if (again) return { id: again.id as string, isNew: false }
    }
    throw new Error(error.message)
  }
  return { id: data.id as string, isNew: true }
}

async function saveBox(admin: SupabaseClient, b: Box, patch: Partial<Box['config']>, extra: Record<string, unknown> = {}) {
  const config = { ...b.config, ...patch }
  b.config = config
  await admin.from('integrations').update({ config, updated_at: new Date().toISOString(), ...extra }).eq('id', b.id)
}

// =====================================================================================================================
// Gmail
// =====================================================================================================================
async function gm(token: string, path: string, init: RequestInit = {}) {
  const r = await fetch(path.startsWith('http') ? path : `${GMAIL}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...(init.headers ?? {}) },
  })
  const d = await r.json().catch(() => ({}))
  if (!r.ok) {
    const e = new Error(`Gmail: ${(d as { error?: { message?: string } }).error?.message ?? r.status}`) as Error & { status?: number }
    e.status = r.status
    throw e
  }
  return d as Record<string, unknown>
}

type GPart = { mimeType?: string; filename?: string; headers?: { name: string; value: string }[]; body?: { data?: string; attachmentId?: string; size?: number }; parts?: GPart[] }
type GMsg = { id: string; threadId: string; labelIds?: string[]; internalDate?: string; snippet?: string; payload?: GPart }

function gmParts(p: GPart | undefined, out: { text: string[]; html: string[]; files: GPart[] }) {
  if (!p) return out
  if (p.filename && (p.body?.attachmentId || p.body?.data)) out.files.push(p)
  else if (p.mimeType === 'text/plain' && p.body?.data) out.text.push(new TextDecoder().decode(unb64url(p.body.data)))
  else if (p.mimeType === 'text/html' && p.body?.data) out.html.push(new TextDecoder().decode(unb64url(p.body.data)))
  for (const c of p.parts ?? []) gmParts(c, out)
  return out
}

/** one Gmail message into the tables (or its labels / read state brought up to date) */
async function gmSave(admin: SupabaseClient, b: Box, token: string, id: string) {
  const m = (await gm(token, `/messages/${id}?format=full`)) as unknown as GMsg
  const labels = m.labelIds ?? []
  if (labels.includes('DRAFT') || labels.includes('SPAM') || labels.includes('TRASH')) return false
  const folder: 'inbox' | 'sent' = labels.includes('SENT') ? 'sent' : 'inbox'
  const isRead = !labels.includes('UNREAD')
  const { data: had } = await admin.from('tenant_mail_messages').select('id, thread_id').eq('integration_id', b.id).eq('ext_id', m.id).maybeSingle()
  if (had) {
    await admin.from('tenant_mail_messages').update({ labels, is_read: isRead }).eq('id', had.id)
    await gmThreadState(admin, had.thread_id as string)
    return false
  }
  const h = (n: string) => m.payload?.headers?.find((x) => x.name.toLowerCase() === n.toLowerCase())?.value ?? ''
  const parse = (v: string) => (v ? splitList(v).map(toAddr) : [])
  const from = parse(h('From'))[0] ?? null
  const to = parse(h('To'))
  const cc = parse(h('Cc'))
  const subject = clean(h('Subject'))
  const parts = gmParts(m.payload, { text: [], html: [], files: [] })
  const text = parts.text.join('\n') || null
  const html = parts.html.join('\n') || null
  const when = m.internalDate ? new Date(Number(m.internalDate)) : new Date()
  const others = folder === 'inbox' ? (from ? [from] : []) : [...to, ...cc]
  const participants = others.map((x) => x.name || x.address).join(', ').slice(0, 300)
  const messageId = ids(h('Message-ID'))[0] ?? (h('Message-ID') || null)
  const refs = [...ids(h('References')), ...ids(h('In-Reply-To'))]
  const thread = await threadFor(admin, b, m.threadId, refs, subject, participants, when.toISOString(), [...others.map((x) => x.address)])
  const key = crypto.randomUUID()
  const files: { filename: string; mimeType: string; content: Uint8Array; contentId?: string }[] = []
  for (const f of parts.files) {
    if ((f.body?.size ?? 0) > MAX_ATTACHMENT) {
      files.push({ filename: f.filename!, mimeType: f.mimeType ?? '', content: new Uint8Array(0) })
      continue
    }
    const data = f.body?.data ?? ((await gm(token, `/messages/${m.id}/attachments/${f.body!.attachmentId}`)) as { data?: string }).data
    const cid = f.headers?.find((x) => x.name.toLowerCase() === 'content-id')?.value
    files.push({ filename: f.filename!, mimeType: f.mimeType ?? '', content: data ? unb64url(data) : new Uint8Array(0), contentId: cid })
  }
  const attachments = await storeAttachments(admin, b.id, key, files)
  const { error } = await admin.from('tenant_mail_messages').insert({
    id: key,
    tenant_id: b.tenant_id,
    integration_id: b.id,
    thread_id: thread.id,
    folder,
    ext_id: m.id,
    message_id: messageId,
    in_reply_to: ids(h('In-Reply-To'))[0] ?? null,
    refs,
    from_name: from?.name || null,
    from_email: from?.address ?? null,
    to_list: to,
    cc_list: cc,
    reply_to: parse(h('Reply-To'))[0]?.address ?? null,
    subject: subject || null,
    text_body: text,
    html_body: html,
    snippet: snippetOf(text, html) || clean(m.snippet),
    sent_at: when.toISOString(),
    is_read: isRead || folder === 'sent',
    labels,
    attachments,
  })
  if (error) {
    if (thread.isNew) await admin.from('tenant_mail_threads').delete().eq('id', thread.id)
    return false
  }
  await gmThreadState(admin, thread.id)
  return true
}

/** a thread's list line, and whether it's archived (no message left in the Inbox) / starred */
async function gmThreadState(admin: SupabaseClient, threadId: string) {
  await admin.rpc('tenant_mail_refresh_thread', { p_thread: threadId })
  const { data } = await admin.from('tenant_mail_messages').select('labels, folder').eq('thread_id', threadId)
  const rows = (data ?? []) as { labels: string[]; folder: string }[]
  const inInbox = rows.some((r) => r.labels.includes('INBOX'))
  const onlySent = rows.every((r) => r.folder === 'sent')
  await admin
    .from('tenant_mail_threads')
    .update({ archived: !inInbox && !onlySent, starred: rows.some((r) => r.labels.includes('STARRED')) })
    .eq('id', threadId)
}

async function gmLabels(admin: SupabaseClient, b: Box, token: string) {
  const d = await gm(token, '/labels')
  const list = ((d.labels ?? []) as { id: string; name: string; type: string; color?: { backgroundColor?: string } }[]).filter(
    (l) => l.type === 'user' || ['INBOX', 'STARRED', 'IMPORTANT', 'SENT'].includes(l.id),
  )
  if (list.length)
    await admin.from('tenant_mail_labels').upsert(
      list.map((l) => ({ integration_id: b.id, tenant_id: b.tenant_id, ext_id: l.id, name: l.name, type: l.type, color: l.color?.backgroundColor ?? null })),
    )
  return list.length
}

async function gmSync(admin: SupabaseClient, b: Box, deadline: number) {
  const token = await googleToken(admin, b.id)
  let added = 0
  const fresh = async () => {
    const prof = await gm(token, '/profile')
    const found: string[] = []
    for (const q of ['in:inbox', 'in:sent']) {
      const d = await gm(token, `/messages?${new URLSearchParams({ q, maxResults: String(FIRST_SYNC / 2) })}`)
      for (const x of (d.messages ?? []) as { id: string }[]) found.push(x.id)
    }
    for (const id of [...new Set(found)].reverse()) {
      if (Date.now() > deadline) break
      if (await gmSave(admin, b, token, id)) added++
    }
    await gmLabels(admin, b, token)
    await saveBox(admin, b, { history_id: String(prof.historyId ?? ''), last_synced_at: new Date().toISOString() }, { status: 'connected', last_error: null })
  }
  if (!b.config.history_id) {
    await fresh()
    return added
  }
  let page: string | undefined
  let last = b.config.history_id
  const touched = new Set<string>()
  try {
    do {
      const d = await gm(token, `/history?${new URLSearchParams({ startHistoryId: b.config.history_id, maxResults: '200', ...(page ? { pageToken: page } : {}) })}`)
      for (const h of (d.history ?? []) as Record<string, { message: { id: string } }[]>[]) {
        for (const k of ['messagesAdded', 'labelsAdded', 'labelsRemoved']) for (const x of h[k] ?? []) touched.add(x.message.id)
      }
      last = String(d.historyId ?? last)
      page = d.nextPageToken as string | undefined
    } while (page && touched.size < PER_RUN * 3)
  } catch (e) {
    // Gmail keeps about a week of history: start again from the latest mail
    if ((e as { status?: number }).status === 404) {
      await saveBox(admin, b, { history_id: '' })
      await fresh()
      return added
    }
    throw e
  }
  let n = 0
  for (const id of touched) {
    if (Date.now() > deadline || n++ >= PER_RUN) break
    try {
      if (await gmSave(admin, b, token, id)) added++
    } catch (e) {
      if ((e as { status?: number }).status !== 404) throw e // deleted on Gmail meanwhile
    }
  }
  await saveBox(admin, b, { history_id: last, last_synced_at: new Date().toISOString() }, { status: 'connected', last_error: null })
  return added
}

// =====================================================================================================================
// Custom mailbox (IMAP / SMTP)
// =====================================================================================================================
function imapOf(c: Conn) {
  return new ImapFlow({ host: c.imap_host, port: c.imap_port, secure: c.imap_port !== 143, auth: { user: c.username, pass: c.password }, logger: false, socketTimeout: 60_000 })
}
function smtpOf(c: Conn) {
  return nodemailer.createTransport({ host: c.smtp_host, port: c.smtp_port, secure: c.smtp_port === 465, auth: { user: c.username, pass: c.password }, connectionTimeout: 20_000 })
}
function friendly(e: unknown, part: 'IMAP' | 'SMTP') {
  const err = e as { message?: string; authenticationFailed?: boolean; responseText?: string }
  const m = `${err.responseText ?? ''} ${err.message ?? ''}`.trim()
  if (/application-specific|app password|InvalidSecondFactor|534/i.test(m)) return `${part}: this account needs an App Password, not the normal password.`
  if (err.authenticationFailed || /auth|credentials|login|535|password/i.test(m)) return `${part}: wrong email / username or password.`
  if (/ENOTFOUND|getaddrinfo|dns/i.test(m)) return `${part}: server name not found. Check the ${part === 'IMAP' ? 'incoming' : 'outgoing'} server.`
  if (/ECONNREFUSED|ETIMEDOUT|timed? ?out/i.test(m)) return `${part}: couldn't reach the server on that port. Check the server and port.`
  if (/certificate|self.signed|TLS|SSL/i.test(m)) return `${part}: the server's SSL certificate doesn't match the server name.`
  return `${part}: ${m || 'connection failed.'}`
}
async function testConn(c: Conn) {
  const imap = imapOf(c)
  try {
    await imap.connect()
  } catch (e) {
    throw new Error(friendly(e, 'IMAP'))
  } finally {
    await imap.logout().catch(() => undefined)
  }
  try {
    await smtpOf(c).verify()
  } catch (e) {
    throw new Error(friendly(e, 'SMTP'))
  }
}
async function connOf(admin: SupabaseClient, b: Box): Promise<Conn> {
  const { data } = await admin.from('tenant_mail_secrets').select('password').eq('integration_id', b.id).maybeSingle()
  if (!data?.password) throw new Error('No password saved for this mailbox. Open it in System Connections and enter it again.')
  const c = b.config
  return { username: c.username || c.email, imap_host: c.imap_host!, imap_port: c.imap_port ?? 993, smtp_host: c.smtp_host!, smtp_port: c.smtp_port ?? 465, password: data.password as string }
}
async function sentPath(imap: ImapFlow) {
  const boxes = await imap.list()
  const special = boxes.find((x) => x.specialUse === '\\Sent')
  if (special) return special.path
  return boxes.find((x) => /^(inbox[./])?sent( items| messages)?$/i.test(x.path))?.path ?? null
}

async function imapSave(admin: SupabaseClient, b: Box, folder: 'inbox' | 'sent', uid: number, seen: boolean, source: Uint8Array, internalDate?: Date | string) {
  const ext = `${folder}:${uid}`
  const { data: dup } = await admin.from('tenant_mail_messages').select('id').eq('integration_id', b.id).eq('ext_id', ext).maybeSingle()
  if (dup) return false
  const p = await PostalMime.parse(source)
  const messageId = p.messageId ? (ids(p.messageId)[0] ?? p.messageId) : null
  if (messageId && folder === 'sent') {
    // sent from BizDock and now found in Sent: the same message
    const { data: mine } = await admin.from('tenant_mail_messages').select('id').eq('integration_id', b.id).eq('folder', 'sent').eq('message_id', messageId).is('ext_id', null).maybeSingle()
    if (mine) {
      await admin.from('tenant_mail_messages').update({ ext_id: ext }).eq('id', mine.id)
      return false
    }
  }
  const from = addrs(p.from ? [p.from] : [])[0] ?? null
  const to = addrs(p.to)
  const cc = addrs(p.cc)
  const refs = [...ids(p.references), ...ids(p.inReplyTo)]
  const when = p.date && !Number.isNaN(Date.parse(p.date)) ? new Date(p.date) : internalDate ? new Date(internalDate) : new Date()
  const others = folder === 'inbox' ? (from ? [from] : []) : [...to, ...cc]
  const participants = others.map((x) => x.name || x.address).join(', ').slice(0, 300)
  const subject = clean(p.subject)
  const thread = await threadFor(admin, b, null, refs, subject, participants, when.toISOString(), others.map((x) => x.address))
  const key = crypto.randomUUID()
  const attachments = await storeAttachments(admin, b.id, key, p.attachments ?? [])
  const { error } = await admin.from('tenant_mail_messages').insert({
    id: key,
    tenant_id: b.tenant_id,
    integration_id: b.id,
    thread_id: thread.id,
    folder,
    ext_id: ext,
    message_id: messageId,
    in_reply_to: ids(p.inReplyTo)[0] ?? null,
    refs,
    from_name: from?.name || null,
    from_email: from?.address ?? null,
    to_list: to,
    cc_list: cc,
    bcc_list: addrs(p.bcc),
    reply_to: addrs(p.replyTo)[0]?.address ?? null,
    subject: subject || null,
    text_body: p.text ?? null,
    html_body: p.html ?? null,
    snippet: snippetOf(p.text, p.html),
    sent_at: when.toISOString(),
    is_read: seen,
    labels: folder === 'inbox' ? ['INBOX'] : ['SENT'],
    attachments,
  })
  if (error) {
    if (thread.isNew) await admin.from('tenant_mail_threads').delete().eq('id', thread.id)
    return false
  }
  await admin.rpc('tenant_mail_refresh_thread', { p_thread: thread.id })
  return true
}

async function imapSync(admin: SupabaseClient, b: Box, deadline: number) {
  const imap = imapOf(await connOf(admin, b))
  let added = 0
  const state = { ...(b.config.sync ?? {}) }
  try {
    await imap.connect()
  } catch (e) {
    throw new Error(friendly(e, 'IMAP'))
  }
  try {
    const folders: { key: 'inbox' | 'sent'; path: string | null }[] = [
      { key: 'inbox', path: 'INBOX' },
      { key: 'sent', path: state.sent?.path ?? (await sentPath(imap)) },
    ]
    for (const f of folders) {
      if (!f.path || Date.now() > deadline) continue
      const lock = await imap.getMailboxLock(f.path)
      try {
        const box = imap.mailbox
        if (!box) continue
        const validity = String(box.uidValidity)
        const prev = state[f.key]
        const fresh = !prev || prev.validity !== validity
        const found: { uid: number; seen: boolean }[] = []
        if (box.exists > 0) {
          const range = fresh ? `${Math.max(1, box.exists - FIRST_SYNC / 2 + 1)}:*` : `${(prev.uid ?? 0) + 1}:*`
          for await (const m of imap.fetch(range, { uid: true, flags: true }, { uid: !fresh })) {
            if (!fresh && m.uid <= (prev.uid ?? 0)) continue
            found.push({ uid: m.uid, seen: m.flags?.has('\\Seen') ?? false })
          }
        }
        found.sort((x, y) => x.uid - y.uid)
        const batch = found.slice(0, PER_RUN)
        let last = fresh ? 0 : (prev.uid ?? 0)
        if (fresh && batch.length) last = batch[0].uid - 1
        for (const m of batch) {
          if (Date.now() > deadline) break
          const msg = await imap.fetchOne(String(m.uid), { uid: true, source: true, internalDate: true }, { uid: true })
          if (msg && msg.source && (await imapSave(admin, b, f.key, m.uid, m.seen || f.key === 'sent', msg.source, msg.internalDate))) added++
          last = m.uid
        }
        if (fresh && !batch.length) last = Math.max(0, Number(box.uidNext ?? 1) - 1)
        state[f.key] = { validity, uid: last, ...(f.key === 'sent' ? { path: f.path } : {}) }
      } finally {
        lock.release()
      }
    }
  } finally {
    await imap.logout().catch(() => undefined)
  }
  await saveBox(admin, b, { sync: state, last_synced_at: new Date().toISOString() }, { status: 'connected', last_error: null })
  return added
}

/** IMAP flags on the server (best effort; BizDock shows the change either way) */
async function imapFlags(admin: SupabaseClient, b: Box, threadId: string, fn: (imap: ImapFlow, uids: string) => Promise<unknown>) {
  const { data } = await admin.from('tenant_mail_messages').select('ext_id').eq('thread_id', threadId).eq('folder', 'inbox')
  const uids = ((data ?? []) as { ext_id: string | null }[]).map((r) => r.ext_id?.split(':')[1]).filter(Boolean)
  if (!uids.length) return
  try {
    const imap = imapOf(await connOf(admin, b))
    await imap.connect()
    try {
      const lock = await imap.getMailboxLock('INBOX')
      try {
        await fn(imap, uids.join(','))
      } finally {
        lock.release()
      }
    } finally {
      await imap.logout().catch(() => undefined)
    }
  } catch {
    /* kept in BizDock only */
  }
}

// =====================================================================================================================
// both
// =====================================================================================================================
async function syncBox(admin: SupabaseClient, b: Box, deadline: number) {
  if (b.config.demo === 'true') return 0
  try {
    return b.config.kind === 'gmail' ? await gmSync(admin, b, deadline) : await imapSync(admin, b, deadline)
  } catch (e) {
    const message = (e as Error).message
    await admin.from('integrations').update({ status: 'error', last_error: message }).eq('id', b.id)
    throw e
  }
}

async function send(admin: SupabaseClient, b: Box, memberId: string | null, body: Record<string, unknown>) {
  const to = splitList(body.to)
  const cc = splitList(body.cc)
  const bcc = splitList(body.bcc)
  if (!to.length) throw new Error('Add at least one email in To.')
  const bad = [...to, ...cc, ...bcc].find((x) => !isEmail(x))
  if (bad) throw new Error(`“${bad}” isn't an email address.`)
  const subject = clean(String(body.subject ?? ''))
  const plain = String(body.text ?? '').replace(/\r\n/g, '\n').trimEnd()
  if (!plain && !(body.attachments as unknown[] | undefined)?.length && !body.forward_of) throw new Error('Write a message.')

  let thread: string | null = null
  let extThread: string | undefined
  let inReplyTo: string | undefined
  let references: string[] = []
  let quoteText = ''
  let quoteHtml = ''
  const quoteOf = (orig: Record<string, unknown>) => {
    const who = orig.from_name ? `${orig.from_name} <${orig.from_email}>` : String(orig.from_email ?? '')
    const when = new Date(String(orig.sent_at)).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })
    const text = (orig.text_body as string | null) ?? snippetOf(null, orig.html_body as string | null)
    return { who, when, text }
  }
  if (body.reply_to) {
    const { data: orig } = await admin.from('tenant_mail_messages').select('*').eq('id', String(body.reply_to)).eq('integration_id', b.id).maybeSingle()
    if (orig) {
      thread = orig.thread_id
      const { data: t } = await admin.from('tenant_mail_threads').select('ext_thread_id').eq('id', orig.thread_id).maybeSingle()
      extThread = (t?.ext_thread_id as string | null) ?? undefined
      if (orig.message_id) {
        inReplyTo = orig.message_id
        references = [...(orig.refs ?? []), orig.message_id].slice(-30)
      }
      const q = quoteOf(orig)
      quoteText = `\n\nOn ${q.when}, ${q.who} wrote:\n${q.text.split('\n').map((l: string) => `> ${l}`).join('\n')}`
      quoteHtml = `<br><div>On ${escapeHtml(q.when)}, ${escapeHtml(q.who)} wrote:</div><blockquote style="margin:0 0 0 .8ex;border-left:1px solid #ccc;padding-left:1ex">${orig.html_body ?? escapeHtml(q.text).replace(/\n/g, '<br>')}</blockquote>`
    }
  }
  const forwarded: { filename: string; contentType: string; content: Uint8Array }[] = []
  if (body.forward_of) {
    const { data: orig } = await admin.from('tenant_mail_messages').select('*').eq('id', String(body.forward_of)).eq('integration_id', b.id).maybeSingle()
    if (orig) {
      const q = quoteOf(orig)
      const toLine = ((orig.to_list ?? []) as Addr[]).map((x) => (x.name ? `${x.name} <${x.address}>` : x.address)).join(', ')
      const head = ['---------- Forwarded message ---------', `From: ${q.who}`, `Date: ${q.when}`, `Subject: ${orig.subject ?? ''}`, `To: ${toLine}`]
      quoteText = `\n\n${head.join('\n')}\n\n${q.text}`
      quoteHtml = `<br><div>${head.map(escapeHtml).join('<br>')}</div><br>${orig.html_body ?? escapeHtml(q.text).replace(/\n/g, '<br>')}`
      for (const f of (orig.attachments ?? []) as Att[]) {
        if (!f.path) continue
        const { data: blob } = await admin.storage.from(BUCKET).download(f.path)
        if (blob) forwarded.push({ filename: f.name, contentType: f.type, content: new Uint8Array(await blob.arrayBuffer()) })
      }
    }
  }

  const sig = b.config.signature?.trim() ?? ''
  const text = `${plain}${sig ? `\n\n${sig}` : ''}${quoteText}`
  const userHtml = typeof body.html === 'string' && body.html.trim() ? body.html : escapeHtml(plain).replace(/\n/g, '<br>')
  const sigHtml = sig ? `<br><br><div>${escapeHtml(sig).replace(/\n/g, '<br>')}</div>` : ''
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px">${userHtml}${sigHtml}</div>${quoteHtml}`
  const files = [
    ...forwarded,
    ...((body.attachments ?? []) as { name: string; type: string; data: string; cid?: string }[]).map((f) => ({
      filename: f.name,
      contentType: f.type || 'application/octet-stream',
      content: Uint8Array.from(atob(f.data), (ch) => ch.charCodeAt(0)),
      cid: f.cid || undefined,
    })),
  ] as { filename: string; contentType: string; content: Uint8Array; cid?: string }[]
  if (files.reduce((t, f) => t + f.content.byteLength, 0) > 20 * 1024 * 1024) throw new Error('Attachments can be up to 20 MB in total.')

  const email = b.config.email
  const messageId = `<${crypto.randomUUID()}@${email.split('@')[1]}>`
  const from = { name: b.config.display_name || email, address: email }
  const mail = {
    from,
    to,
    cc: cc.length ? cc : undefined,
    bcc: bcc.length ? bcc : undefined,
    subject,
    text,
    html,
    messageId,
    inReplyTo,
    references: references.length ? references : undefined,
    attachments: files.map((f) => ({ filename: f.filename, contentType: f.contentType, content: Buffer.from(f.content), cid: f.cid })),
  }
  const build = (m: Record<string, unknown>): Promise<Buffer> =>
    new Promise((res, rej) => new MailComposer(m).compile().build((err: Error | null, msg: Buffer) => (err ? rej(err) : res(msg))))

  if (b.config.kind === 'gmail') {
    // Gmail sends it (Bcc kept in the message for Gmail; Gmail strips it) and keeps it in Sent; then it's brought in
    const token = await googleToken(admin, b.id)
    const raw = await build({ ...mail, keepBcc: true })
    const sent = (await gm(token, '/messages/send', { method: 'POST', body: JSON.stringify({ raw: b64url(new Uint8Array(raw)), ...(extThread ? { threadId: extThread } : {}) }) })) as { id: string; threadId: string }
    await gmSave(admin, b, token, sent.id)
    const { data: row } = await admin.from('tenant_mail_messages').select('id, thread_id').eq('integration_id', b.id).eq('ext_id', sent.id).maybeSingle()
    if (row) await admin.from('tenant_mail_messages').update({ sent_by: memberId, html_body: html, text_body: text }).eq('id', row.id)
    return { thread_id: (row?.thread_id as string) ?? thread, note: null }
  }

  const conn = await connOf(admin, b)
  const raw = await build({ ...mail, bcc: undefined })
  try {
    await smtpOf(conn).sendMail({ envelope: { from: email, to: [...to, ...cc, ...bcc].map((x) => x.replace(/^.*<(.+)>$/, '$1')) }, raw })
  } catch (e) {
    throw new Error(friendly(e, 'SMTP'))
  }
  // a copy in the mailbox's Sent folder (Gmail / Google Workspace keep their own)
  let note: string | null = null
  if (!/(^|\.)gmail\.com$|google/i.test(conn.smtp_host))
    try {
      const imap = imapOf(conn)
      await imap.connect()
      try {
        const path = b.config.sync?.sent?.path ?? (await sentPath(imap))
        if (path) await imap.append(path, raw, ['\\Seen'])
      } finally {
        await imap.logout().catch(() => undefined)
      }
    } catch {
      note = 'Sent, but the copy couldn’t be saved in the mailbox’s Sent folder.'
    }
  const now = new Date().toISOString()
  if (!thread) {
    const people = [...to, ...cc].map(toAddr)
    thread = (await threadFor(admin, b, null, [], subject, people.map((x) => x.name || x.address).join(', ').slice(0, 300), now, people.map((x) => x.address))).id
  }
  const key = crypto.randomUUID()
  const attachments = await storeAttachments(admin, b.id, key, files.map((f) => ({ filename: f.filename, mimeType: f.contentType, content: f.content, contentId: f.cid })))
  const { error } = await admin.from('tenant_mail_messages').insert({
    id: key,
    tenant_id: b.tenant_id,
    integration_id: b.id,
    thread_id: thread,
    folder: 'sent',
    ext_id: null,
    message_id: messageId,
    in_reply_to: inReplyTo ?? null,
    refs: references,
    from_name: from.name,
    from_email: email,
    to_list: to.map(toAddr),
    cc_list: cc.map(toAddr),
    bcc_list: bcc.map(toAddr),
    subject: subject || null,
    text_body: text,
    html_body: html,
    snippet: snippetOf(plain, null),
    sent_at: now,
    is_read: true,
    labels: ['SENT'],
    attachments,
    sent_by: memberId,
  })
  if (error) throw new Error(error.message)
  await admin.rpc('tenant_mail_refresh_thread', { p_thread: thread })
  return { thread_id: thread, note }
}

/** read / unread, archive / inbox, star, labels: on Gmail (or the IMAP server), then here */
async function change(admin: SupabaseClient, b: Box, threadId: string, add: string[], remove: string[]) {
  const { data: t } = await admin.from('tenant_mail_threads').select('id, ext_thread_id').eq('id', threadId).eq('integration_id', b.id).maybeSingle()
  if (!t) throw new Error('Conversation not found.')
  if (b.config.kind === 'gmail' && t.ext_thread_id && b.config.demo !== 'true') {
    const token = await googleToken(admin, b.id)
    await gm(token, `/threads/${t.ext_thread_id}/modify`, { method: 'POST', body: JSON.stringify({ addLabelIds: add, removeLabelIds: remove }) })
  } else if (b.config.kind === 'custom' && b.config.demo !== 'true') {
    if (add.includes('UNREAD')) await imapFlags(admin, b, threadId, (imap, uids) => imap.messageFlagsRemove(uids, ['\\Seen'], { uid: true }))
    if (remove.includes('UNREAD')) await imapFlags(admin, b, threadId, (imap, uids) => imap.messageFlagsAdd(uids, ['\\Seen'], { uid: true }))
    if (add.includes('STARRED')) await imapFlags(admin, b, threadId, (imap, uids) => imap.messageFlagsAdd(uids, ['\\Flagged'], { uid: true }))
    if (remove.includes('STARRED')) await imapFlags(admin, b, threadId, (imap, uids) => imap.messageFlagsRemove(uids, ['\\Flagged'], { uid: true }))
  }
  const { data: msgs } = await admin.from('tenant_mail_messages').select('id, labels, folder').eq('thread_id', threadId)
  for (const m of (msgs ?? []) as { id: string; labels: string[]; folder: string }[]) {
    // Gmail puts the Inbox / Unread / labels on messages it received; archive & labels apply to the whole conversation
    const forThis = add.filter((l) => !(l === 'INBOX' || l === 'UNREAD') || m.folder === 'inbox')
    const labels = [...new Set([...m.labels.filter((l) => !remove.includes(l)), ...forThis])]
    await admin.from('tenant_mail_messages').update({ labels, is_read: !labels.includes('UNREAD') || m.folder === 'sent' }).eq('id', m.id)
  }
  await gmThreadState(admin, threadId)
}

// ---------- entry ----------
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return fail('Use POST', 405)
  const url = Deno.env.get('SUPABASE_URL')!
  const admin = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const action = String(body.action ?? '')
  const started = Date.now()

  // the cron: every connected mailbox, while there's time
  const cron = req.headers.get('x-cron-secret')
  if (cron) {
    const { data: secret } = await admin.rpc('workflow_cron_secret')
    if (!secret || cron !== secret) return fail('Not allowed', 401)
    if (action !== 'sync') return fail('Unknown action')
    const { data } = await admin.from('integrations').select('id, tenant_id, status, owner_member_id, config').eq('provider', 'email').eq('is_enabled', true).neq('status', 'disconnected')
    const boxes = ((data ?? []) as Box[]).filter((x) => x.config?.demo !== 'true')
    // the ones waiting longest first
    boxes.sort((x, y) => String(x.config.last_synced_at ?? '').localeCompare(String(y.config.last_synced_at ?? '')))
    const out: { id: string; added?: number; error?: string }[] = []
    for (const b of boxes) {
      if (Date.now() - started > 110_000) break
      try {
        out.push({ id: b.id, added: await syncBox(admin, b, started + 120_000) })
      } catch (e) {
        out.push({ id: b.id, error: (e as Error).message })
      }
    }
    return json({ boxes: out })
  }

  const asCaller = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } },
    auth: { persistSession: false },
  })
  const { data: me } = await asCaller.auth.getUser()
  if (!me.user) return fail('Please log in again.', 401)

  /** a mailbox the caller can open (the same check the Email page uses) */
  const boxFor = async (integrationId: string) => {
    const { data: row } = await admin.from('integrations').select('id, tenant_id, status, owner_member_id, config').eq('id', integrationId).eq('provider', 'email').maybeSingle()
    if (!row) throw new Error('Mailbox not found.')
    const { data: mine } = await asCaller.rpc('tenant_mailboxes', { p_tenant: row.tenant_id })
    if (!((mine ?? []) as { id: string }[]).some((x) => x.id === row.id)) throw new Error('You don’t have access to this mailbox (Access Control → Email).')
    return row as Box
  }
  const boxOfThread = async (threadId: string) => {
    const { data: t } = await admin.from('tenant_mail_threads').select('integration_id').eq('id', threadId).maybeSingle()
    if (!t) throw new Error('Conversation not found.')
    return boxFor(t.integration_id as string)
  }
  const memberOf = async (tenantId: string) => {
    const { data } = await admin.from('tenant_members').select('id').eq('tenant_id', tenantId).eq('user_id', me.user!.id).maybeSingle()
    return (data?.id as string | undefined) ?? null
  }

  try {
    if (action === 'save') {
      // Custom mailbox (System Connections → Email → Custom)
      const tenantId = String(body.tenant_id ?? '')
      const { data: may } = await asCaller.rpc('can_manage_integrations', { p_tenant: tenantId })
      if (!may) return fail('You need “Settings & integrations” access to add a mailbox.', 403)
      const { data: t } = await admin.from('tenants').select('connections').eq('id', tenantId).maybeSingle()
      if (!(t?.connections as Record<string, { allowed?: boolean }> | null)?.email?.allowed) return fail('Email isn’t enabled for your workspace. Ask BizDock to turn it on.')
      const id = body.id ? String(body.id) : null
      const email = clean(String(body.email ?? '')).toLowerCase()
      if (!isEmail(email)) return fail('Enter the mailbox email, like sales@yourbusiness.com.')
      const fields = {
        kind: 'custom' as const,
        provider: clean(String(body.provider ?? 'other')) || 'other',
        email,
        display_name: clean(String(body.display_name ?? '')),
        username: clean(String(body.username ?? '')) || email,
        imap_host: clean(String(body.imap_host ?? '')).toLowerCase(),
        imap_port: Number(body.imap_port) || 993,
        smtp_host: clean(String(body.smtp_host ?? '')).toLowerCase(),
        smtp_port: Number(body.smtp_port) || 465,
        signature: String(body.signature ?? '').trim(),
      }
      if (!fields.imap_host || !fields.smtp_host) return fail('Enter the incoming (IMAP) and outgoing (SMTP) server.')
      let password = String(body.password ?? '')
      let old: Box | null = null
      if (id) {
        const { data } = await admin.from('integrations').select('id, tenant_id, status, owner_member_id, config').eq('id', id).eq('tenant_id', tenantId).eq('provider', 'email').maybeSingle()
        if (!data) return fail('Mailbox not found.', 404)
        old = data as Box
        if (!password) {
          const { data: s } = await admin.from('tenant_mail_secrets').select('password').eq('integration_id', id).maybeSingle()
          password = (s?.password as string) ?? ''
        }
      }
      if (!password) return fail('Enter the mailbox password.')
      await testConn({ ...fields, password })
      let boxId: string
      if (old) {
        const config = { ...old.config, ...fields }
        const { error } = await admin.from('integrations').update({ config, label: email, status: 'connected', last_error: null, is_enabled: true }).eq('id', old.id)
        if (error) throw new Error(error.message)
        boxId = old.id
      } else {
        const { data: dup } = await admin.from('integrations').select('id').eq('tenant_id', tenantId).eq('provider', 'email').eq('config->>email', email).maybeSingle()
        if (dup) return fail('This mailbox is already connected.')
        const { data, error } = await admin
          .from('integrations')
          .insert({ tenant_id: tenantId, provider: 'email', label: email, config: fields, status: 'connected', is_enabled: true, connected_by: await memberOf(tenantId) })
          .select('id')
          .single()
        if (error) throw new Error(error.message)
        boxId = data.id
      }
      const { error: se } = await admin.from('tenant_mail_secrets').upsert({ integration_id: boxId, password, updated_at: new Date().toISOString() })
      if (se) throw new Error(se.message)
      const { data: fresh } = await admin.from('integrations').select('id, tenant_id, status, owner_member_id, config').eq('id', boxId).single()
      let added = 0
      let syncError: string | null = null
      try {
        added = await syncBox(admin, fresh as Box, started + 100_000)
      } catch (e) {
        syncError = (e as Error).message
      }
      return json({ id: boxId, added, sync_error: syncError })
    }
    if (action === 'settings') {
      const b = await boxFor(String(body.integration_id ?? ''))
      const patch: Partial<Box['config']> = {}
      if (typeof body.display_name === 'string') patch.display_name = clean(body.display_name)
      if (typeof body.signature === 'string') patch.signature = body.signature.trim()
      await saveBox(admin, b, patch)
      return json({ ok: true })
    }
    if (action === 'test') {
      const b = await boxFor(String(body.integration_id ?? ''))
      if (b.config.kind === 'gmail') await gm(await googleToken(admin, b.id), '/profile')
      else await testConn(await connOf(admin, b))
      await admin.from('integrations').update({ status: 'connected', last_error: null }).eq('id', b.id)
      return json({ ok: true })
    }
    if (action === 'sync') {
      const b = await boxFor(String(body.integration_id ?? ''))
      return json({ added: await syncBox(admin, b, started + 100_000) })
    }
    if (action === 'labels') {
      const b = await boxFor(String(body.integration_id ?? ''))
      if (b.config.kind !== 'gmail' || b.config.demo === 'true') return json({ labels: 0 })
      return json({ labels: await gmLabels(admin, b, await googleToken(admin, b.id)) })
    }
    if (action === 'send') {
      const b = await boxFor(String(body.integration_id ?? ''))
      if (b.config.demo === 'true') return fail('This is a sample mailbox: connect your own Gmail in System Connections → Email to send.')
      return json(await send(admin, b, await memberOf(b.tenant_id), body))
    }
    if (action === 'read') {
      const tid = String(body.thread_id ?? '')
      const b = await boxOfThread(tid)
      const read = body.read !== false
      await change(admin, b, tid, read ? [] : ['UNREAD'], read ? ['UNREAD'] : [])
      return json({ ok: true })
    }
    if (action === 'archive') {
      const tid = String(body.thread_id ?? '')
      const b = await boxOfThread(tid)
      const archived = body.archived !== false
      await change(admin, b, tid, archived ? [] : ['INBOX'], archived ? ['INBOX'] : [])
      if (b.config.kind === 'custom') await admin.from('tenant_mail_threads').update({ archived }).eq('id', tid)
      return json({ ok: true })
    }
    if (action === 'star') {
      const tid = String(body.thread_id ?? '')
      const b = await boxOfThread(tid)
      const starred = body.starred !== false
      await change(admin, b, tid, starred ? ['STARRED'] : [], starred ? [] : ['STARRED'])
      return json({ ok: true })
    }
    if (action === 'label') {
      const tid = String(body.thread_id ?? '')
      const b = await boxOfThread(tid)
      const add = ((body.add ?? []) as unknown[]).map(String).filter(Boolean)
      const remove = ((body.remove ?? []) as unknown[]).map(String).filter(Boolean)
      await change(admin, b, tid, add, remove)
      return json({ ok: true })
    }
    if (action === 'attachment') {
      const { data: m } = await admin.from('tenant_mail_messages').select('thread_id, attachments').eq('id', String(body.message_id ?? '')).maybeSingle()
      if (!m) return fail('Message not found.', 404)
      await boxOfThread(m.thread_id as string)
      const f = ((m.attachments ?? []) as Att[])[Number(body.index) || 0]
      if (!f?.path) return fail('This attachment was too big to copy into BizDock. Open it in your mailbox.')
      const { data: signed, error } = await admin.storage.from(BUCKET).createSignedUrl(f.path, 300, { download: f.name })
      if (error) throw new Error(error.message)
      return json({ url: signed.signedUrl })
    }
    return fail('Unknown action')
  } catch (e) {
    return fail((e as Error).message || 'Something went wrong.')
  }
})
