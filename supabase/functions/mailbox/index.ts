// mailbox: BizDock admin → Email. The platform's own mailboxes (support@bizdock.in, tech@bizdock.in, …) on cPanel.
// IMAP (port 993) brings mail in, SMTP (port 465) sends it; a copy of what's sent goes into the mailbox's Sent folder,
// so cPanel webmail shows it too. Mail is never deleted from the server.
//
//   POST { action: 'save', id?, email, display_name, username, password?, imap_host, imap_port, smtp_host, smtp_port, signature }
//        tests IMAP + SMTP first; saves only when both work (password stays server-side)
//   POST { action: 'test', id }
//   POST { action: 'sync', account_id? }                      new mail of one / every enabled mailbox
//   POST { action: 'send', account_id, to, cc?, bcc?, subject, text, reply_to?: message row id,
//          forward_of?: message row id (its text quoted, its attachments sent along),
//          attachments?: [{ name, type, data (base64) }] }
//        html?: the formatted message (pictures in it as cid: → attachments with that cid), signature?: false = without it,
//        send_at?: ISO time → kept in admin_mail_outbox and sent by the cron when due (Schedule send)
//   POST { action: 'read', thread_id }                        marks the conversation read (here and on the server)
//
// Who: platform owners (admin) for BizDock's own mailboxes; with tenant_id, a workspace's Email page for that workspace's
// mailboxes (tenant_id on admin_mail_accounts): Email (email.view) reads and sends, System Connections (settings.edit) adds
// and changes them. The cron admin-mail calls { action: 'sync' } with x-cron-secret every 2 minutes (every mailbox).
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2.49.4'
import { ImapFlow } from 'npm:imapflow@1.7.8'
import nodemailer from 'npm:nodemailer@6.10.1'
import MailComposer from 'npm:nodemailer@6.10.1/lib/mail-composer/index.js'
import PostalMime from 'npm:postal-mime@2.7.6'
import { Buffer } from 'node:buffer'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
const fail = (message: string, status = 400) => json({ error: message }, status)

const BUCKET = 'admin-mail'
/** first look at a mailbox: this many of its latest messages per folder */
const FIRST_SYNC = 30
/** most new messages per folder in one run (the rest come in the next run) */
const PER_RUN = 40
/** attachments bigger than this aren't copied (the mail still shows them by name) */
const MAX_ATTACHMENT = 10 * 1024 * 1024

type Account = {
  id: string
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
  sync_state: Record<string, { validity?: string; uid?: number; path?: string }>
}
type Conn = Pick<Account, 'username' | 'imap_host' | 'imap_port' | 'smtp_host' | 'smtp_port'> & { password: string }
type Addr = { name: string; address: string }
type Att = { name: string; type: string; size: number; path: string | null; cid?: string | null }

// ---------- connections ----------
function imapOf(c: Conn) {
  return new ImapFlow({
    host: c.imap_host,
    port: c.imap_port,
    secure: c.imap_port !== 143,
    auth: { user: c.username, pass: c.password },
    logger: false,
    socketTimeout: 60_000,
  })
}
function smtpOf(c: Conn) {
  return nodemailer.createTransport({
    host: c.smtp_host,
    port: c.smtp_port,
    secure: c.smtp_port === 465,
    auth: { user: c.username, pass: c.password },
    connectionTimeout: 20_000,
  })
}

/** plain words for the usual connection errors */
function friendly(e: unknown, part: 'IMAP' | 'SMTP') {
  const err = e as { message?: string; code?: string; authenticationFailed?: boolean; responseText?: string }
  const m = `${err.responseText ?? ''} ${err.message ?? ''}`.trim()
  if (/application-specific|app password|InvalidSecondFactor|534/i.test(m))
    return `${part}: this account needs an App Password, not the normal password (see Prompt & steps).`
  if (err.authenticationFailed || /auth|credentials|login|535|password/i.test(m))
    return `${part}: wrong email / username or password.`
  if (/ENOTFOUND|getaddrinfo|dns/i.test(m)) return `${part}: server name not found. Check the ${part === 'IMAP' ? 'incoming' : 'outgoing'} server.`
  if (/ECONNREFUSED|ETIMEDOUT|timed? ?out/i.test(m)) return `${part}: couldn't reach the server on that port. Check the server and port.`
  if (/certificate|self.signed|TLS|SSL/i.test(m)) return `${part}: the server's SSL certificate doesn't match. Use the server name cPanel shows (e.g. mail.yourdomain.com).`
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

async function connOf(admin: SupabaseClient, a: Account): Promise<Conn> {
  const { data } = await admin.from('admin_mail_secrets').select('password').eq('account_id', a.id).maybeSingle()
  if (!data?.password) throw new Error('No password saved for this mailbox. Open Settings and enter it again.')
  return { ...a, password: data.password as string }
}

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
  // drop quoted reply lines so the list shows what's new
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

async function storeAttachments(admin: SupabaseClient, accountId: string, key: string, list: { filename?: string | null; mimeType?: string; content: ArrayBuffer | Uint8Array | string; contentId?: string }[]) {
  const out: Att[] = []
  for (const [i, f] of list.entries()) {
    const body = typeof f.content === 'string' ? new TextEncoder().encode(f.content) : new Uint8Array(f.content as ArrayBuffer)
    const name = f.filename || `attachment-${i + 1}`
    const type = f.mimeType || 'application/octet-stream'
    let path: string | null = null
    if (body.byteLength <= MAX_ATTACHMENT) {
      const p = `${accountId}/${key}/${i}-${safeName(name)}`
      const { error } = await admin.storage.from(BUCKET).upload(p, body, { contentType: type, upsert: true })
      if (!error) path = p
    }
    out.push({ name, type, size: body.byteLength, path, cid: f.contentId ? f.contentId.replace(/^<|>$/g, '') : null })
  }
  return out
}

/** the conversation a message belongs to: one that holds any message it answers / refers to, else a new one */
async function threadFor(admin: SupabaseClient, a: Account, refs: string[], subject: string, participants: string, at: string) {
  if (refs.length) {
    const { data } = await admin
      .from('admin_mail_messages')
      .select('thread_id')
      .eq('account_id', a.id)
      .in('message_id', refs.slice(-50))
      .limit(1)
    if (data?.[0]) return { id: data[0].thread_id as string, isNew: false }
  }
  const { data, error } = await admin
    .from('admin_mail_threads')
    .insert({ account_id: a.id, subject: subject || null, participants, last_message_at: at })
    .select('id')
    .single()
  if (error) throw new Error(error.message)
  return { id: data.id as string, isNew: true }
}

// ---------- receive ----------
async function sentPath(imap: ImapFlow) {
  const boxes = await imap.list()
  const special = boxes.find((b) => b.specialUse === '\\Sent')
  if (special) return special.path
  const named = boxes.find((b) => /^(inbox[./])?sent( items| messages)?$/i.test(b.path))
  return named?.path ?? null
}

async function syncAccount(admin: SupabaseClient, a: Account) {
  const conn = await connOf(admin, a)
  const imap = imapOf(conn)
  let added = 0
  const state = { ...(a.sync_state ?? {}) }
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
      if (!f.path) continue
      const lock = await imap.getMailboxLock(f.path)
      try {
        const box = imap.mailbox
        if (!box) continue
        const validity = String(box.uidValidity)
        const prev = state[f.key]
        const fresh = !prev || prev.validity !== validity
        // the uids to bring in (oldest first)
        const found: { uid: number; seen: boolean }[] = []
        if (box.exists > 0) {
          const range = fresh ? `${Math.max(1, box.exists - FIRST_SYNC + 1)}:*` : `${(prev.uid ?? 0) + 1}:*`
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
          const msg = await imap.fetchOne(String(m.uid), { uid: true, source: true, internalDate: true }, { uid: true })
          if (msg && msg.source) {
            if (await saveIncoming(admin, a, f.key, m.uid, m.seen || f.key === 'sent', msg.source, msg.internalDate)) added++
          }
          last = m.uid
        }
        // nothing new: remember where the folder is now
        if (fresh && !batch.length) last = Math.max(0, Number(box.uidNext ?? 1) - 1)
        state[f.key] = { validity, uid: last, ...(f.key === 'sent' ? { path: f.path } : {}) }
      } finally {
        lock.release()
      }
    }
  } finally {
    await imap.logout().catch(() => undefined)
  }
  await admin
    .from('admin_mail_accounts')
    .update({ sync_state: state, last_synced_at: new Date().toISOString(), status: 'connected', last_error: null })
    .eq('id', a.id)
  return added
}

async function saveIncoming(admin: SupabaseClient, a: Account, folder: 'inbox' | 'sent', uid: number, seen: boolean, source: Uint8Array, internalDate?: Date | string) {
  // already here (another run, or a message sent from BizDock that's now in Sent)?
  const { data: dup } = await admin.from('admin_mail_messages').select('id').eq('account_id', a.id).eq('folder', folder).eq('uid', uid).maybeSingle()
  if (dup) return false
  const p = await PostalMime.parse(source)
  const messageId = p.messageId ? (ids(p.messageId)[0] ?? p.messageId) : null
  if (messageId && folder === 'sent') {
    const { data: mine } = await admin
      .from('admin_mail_messages')
      .select('id')
      .eq('account_id', a.id)
      .eq('folder', 'sent')
      .eq('message_id', messageId)
      .is('uid', null)
      .maybeSingle()
    if (mine) {
      await admin.from('admin_mail_messages').update({ uid }).eq('id', mine.id)
      return false
    }
  }
  const from = addrs(p.from ? [p.from] : [])[0] ?? null
  const to = addrs(p.to)
  const cc = addrs(p.cc)
  const bcc = addrs(p.bcc)
  const refs = [...ids(p.references), ...ids(p.inReplyTo)]
  const when = p.date && !Number.isNaN(Date.parse(p.date)) ? new Date(p.date) : internalDate ? new Date(internalDate) : new Date()
  const others = folder === 'inbox' ? (from ? [from] : []) : [...to, ...cc]
  const participants = others.map((x) => x.name || x.address).join(', ').slice(0, 300)
  const subject = clean(p.subject)
  const thread = await threadFor(admin, a, refs, subject, participants, when.toISOString())
  const key = crypto.randomUUID()
  const attachments = await storeAttachments(admin, a.id, key, p.attachments ?? [])
  const { data: row, error } = await admin
    .from('admin_mail_messages')
    .insert({
      id: key,
      account_id: a.id,
      thread_id: thread.id,
      folder,
      uid,
      message_id: messageId,
      in_reply_to: ids(p.inReplyTo)[0] ?? null,
      refs,
      from_name: from?.name || null,
      from_email: from?.address ?? null,
      to_list: to,
      cc_list: cc,
      bcc_list: bcc,
      reply_to: addrs(p.replyTo)[0]?.address ?? null,
      subject: subject || null,
      text_body: p.text ?? null,
      html_body: p.html ?? null,
      snippet: snippetOf(p.text, p.html),
      sent_at: when.toISOString(),
      is_read: seen,
      attachments,
    })
    .select('id')
    .maybeSingle()
  if (error || !row) {
    // another run saved it first
    if (thread.isNew) await admin.from('admin_mail_threads').delete().eq('id', thread.id)
    return false
  }
  await admin.rpc('admin_mail_refresh_thread', { p_thread: thread.id })
  return true
}

/** onlyTenant: undefined = every mailbox (cron), null = BizDock's own, a workspace id = that workspace's */
async function syncAll(admin: SupabaseClient, onlyId?: string, onlyTenant?: string | null) {
  let q = admin.from('admin_mail_accounts').select('*').eq('is_enabled', true)
  if (onlyId) q = q.eq('id', onlyId)
  if (onlyTenant !== undefined) q = onlyTenant ? q.eq('tenant_id', onlyTenant) : q.is('tenant_id', null)
  const { data } = await q
  const out: { id: string; email: string; added?: number; error?: string }[] = []
  for (const a of (data ?? []) as Account[]) {
    try {
      out.push({ id: a.id, email: a.email, added: await syncAccount(admin, a) })
    } catch (e) {
      const message = (e as Error).message
      await admin.from('admin_mail_accounts').update({ status: 'error', last_error: message, last_synced_at: new Date().toISOString() }).eq('id', a.id)
      out.push({ id: a.id, email: a.email, error: message })
    }
  }
  return out
}

// ---------- send ----------
async function send(admin: SupabaseClient, userId: string, b: Record<string, unknown>) {
  const { data: acc } = await admin.from('admin_mail_accounts').select('*').eq('id', String(b.account_id ?? '')).maybeSingle()
  if (!acc) throw new Error('Pick the mailbox to send from.')
  const a = acc as Account
  const conn = await connOf(admin, a)
  const to = splitList(b.to)
  const cc = splitList(b.cc)
  const bcc = splitList(b.bcc)
  if (!to.length) throw new Error('Add at least one email in To.')
  const bad = [...to, ...cc, ...bcc].find((x) => !isEmail(x))
  if (bad) throw new Error(`“${bad}” isn't an email address.`)
  const subject = clean(String(b.subject ?? ''))
  const body = String(b.text ?? '').replace(/\r\n/g, '\n').trimEnd()
  if (!body && !(b.attachments as unknown[] | undefined)?.length && !b.forward_of && !(typeof b.html === 'string' && /<img/i.test(b.html))) throw new Error('Write a message.')

  // answering a message: same conversation, its headers, and the quoted original
  let thread: string | null = null
  let inReplyTo: string | undefined
  let references: string[] = []
  let quoteText = ''
  let quoteHtml = ''
  if (b.reply_to) {
    const { data: orig } = await admin.from('admin_mail_messages').select('*').eq('id', String(b.reply_to)).maybeSingle()
    if (orig) {
      thread = orig.thread_id
      if (orig.message_id) {
        inReplyTo = orig.message_id
        references = [...(orig.refs ?? []), orig.message_id].slice(-30)
      }
      const who = orig.from_name ? `${orig.from_name} <${orig.from_email}>` : orig.from_email
      const when = new Date(orig.sent_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })
      const origText = (orig.text_body ?? snippetOf(null, orig.html_body)) as string
      quoteText = `\n\nOn ${when}, ${who} wrote:\n${origText.split('\n').map((l: string) => `> ${l}`).join('\n')}`
      quoteHtml = `<br><div>On ${escapeHtml(when)}, ${escapeHtml(who ?? '')} wrote:</div><blockquote style="margin:0 0 0 .8ex;border-left:1px solid #ccc;padding-left:1ex">${orig.html_body ?? escapeHtml(origText).replace(/\n/g, '<br>')}</blockquote>`
    }
  }

  // forwarding: the original under the text, with its attachments
  const forwarded: { filename: string; contentType: string; content: Uint8Array }[] = []
  if (b.forward_of) {
    const { data: orig } = await admin.from('admin_mail_messages').select('*').eq('id', String(b.forward_of)).maybeSingle()
    if (orig) {
      const who = orig.from_name ? `${orig.from_name} <${orig.from_email}>` : orig.from_email
      const when = new Date(orig.sent_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })
      const toLine = ((orig.to_list ?? []) as Addr[]).map((x) => (x.name ? `${x.name} <${x.address}>` : x.address)).join(', ')
      const head = ['---------- Forwarded message ---------', `From: ${who}`, `Date: ${when}`, `Subject: ${orig.subject ?? ''}`, `To: ${toLine}`]
      const origText = (orig.text_body ?? snippetOf(null, orig.html_body)) as string
      quoteText = `\n\n${head.join('\n')}\n\n${origText}`
      quoteHtml = `<br><div>${head.map(escapeHtml).join('<br>')}</div><br>${orig.html_body ?? escapeHtml(origText).replace(/\n/g, '<br>')}`
      for (const f of (orig.attachments ?? []) as Att[]) {
        if (!f.path) continue
        const { data: blob } = await admin.storage.from(BUCKET).download(f.path)
        if (blob) forwarded.push({ filename: f.name, contentType: f.type, content: new Uint8Array(await blob.arrayBuffer()) })
      }
    }
  }

  // the mailbox's signature, unless this email was sent without it
  const sig = b.signature !== false && a.signature?.trim() ? a.signature.trim() : ''
  const text = `${body}${sig ? `\n\n${sig}` : ''}${quoteText}`
  // formatted (from the editor) or plain text made into HTML
  const userHtml = typeof b.html === 'string' && b.html.trim() ? b.html : escapeHtml(body).replace(/\n/g, '<br>')
  const sigHtml = sig ? `<br><br><div class="bizdock-signature">${escapeHtml(sig).replace(/\n/g, '<br>')}</div>` : ''
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px">${userHtml}${sigHtml}</div>${quoteHtml}`
  const files: { filename: string; contentType: string; content: Uint8Array; cid?: string }[] = [
    ...forwarded,
    ...((b.attachments ?? []) as { name: string; type: string; data: string; cid?: string }[]).map((f) => ({
      filename: f.name,
      contentType: f.type || 'application/octet-stream',
      content: Uint8Array.from(atob(f.data), (ch) => ch.charCodeAt(0)),
      // pictures put inside the message: shown in place (cid:…), not as attachments
      cid: f.cid || undefined,
    })),
  ]
  if (files.reduce((t, f) => t + f.content.byteLength, 0) > 20 * 1024 * 1024) throw new Error('Attachments can be up to 20 MB in total.')

  const domain = a.email.split('@')[1]
  const messageId = `<${crypto.randomUUID()}@${domain}>`
  const from = { name: a.display_name || a.email, address: a.email }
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
  // the message as it's sent (Bcc kept out of the copy) …
  const raw: Buffer = await new Promise((res, rej) =>
    new MailComposer({ ...mail, bcc: undefined }).compile().build((err: Error | null, msg: Buffer) => (err ? rej(err) : res(msg))),
  )
  try {
    await smtpOf(conn).sendMail({ envelope: { from: a.email, to: [...to, ...cc, ...bcc].map((x) => x.replace(/^.*<(.+)>$/, '$1')) }, raw })
  } catch (e) {
    throw new Error(friendly(e, 'SMTP'))
  }

  // … and a copy in the mailbox's Sent folder (cPanel webmail shows it) — not fatal if it can't be saved.
  // Gmail keeps its own copy of everything sent through it, so not there (it would show twice).
  let copyNote: string | null = null
  if (a.provider !== 'gmail' && !/(^|\.)gmail\.com$/i.test(a.smtp_host)) try {
    const imap = imapOf(conn)
    await imap.connect()
    try {
      const path = a.sync_state?.sent?.path ?? (await sentPath(imap))
      if (path) await imap.append(path, raw, ['\\Seen'])
    } finally {
      await imap.logout().catch(() => undefined)
    }
  } catch {
    copyNote = 'Sent, but the copy couldn’t be saved in the mailbox’s Sent folder.'
  }

  const toAddr = (x: string) => {
    const m = x.match(/^\s*"?([^"<]*)"?\s*<(.+)>\s*$/)
    return m ? { name: m[1].trim(), address: m[2].toLowerCase() } : { name: '', address: x.toLowerCase() }
  }
  const now = new Date().toISOString()
  if (!thread) {
    const t = await threadFor(admin, a, [], subject, [...to, ...cc].map((x) => toAddr(x).name || toAddr(x).address).join(', ').slice(0, 300), now)
    thread = t.id
  }
  const key = crypto.randomUUID()
  const attachments = await storeAttachments(
    admin,
    a.id,
    key,
    files.map((f) => ({ filename: f.filename, mimeType: f.contentType, content: f.content, contentId: f.cid })),
  )
  const { error } = await admin.from('admin_mail_messages').insert({
    id: key,
    account_id: a.id,
    thread_id: thread,
    folder: 'sent',
    uid: null,
    message_id: messageId,
    in_reply_to: inReplyTo ?? null,
    refs: references,
    from_name: from.name,
    from_email: a.email,
    to_list: to.map(toAddr),
    cc_list: cc.map(toAddr),
    bcc_list: bcc.map(toAddr),
    subject: subject || null,
    text_body: text,
    html_body: html,
    snippet: snippetOf(body, null),
    sent_at: now,
    is_read: true,
    attachments,
    sent_by: userId || null,
  })
  if (error) throw new Error(error.message)
  await admin.rpc('admin_mail_refresh_thread', { p_thread: thread })
  return { thread_id: thread, note: copyNote }
}

// ---------- schedule send ----------
/** keeps the email to send at `send_at` (checked as if sending now, so mistakes show straight away) */
async function schedule(admin: SupabaseClient, userId: string, b: Record<string, unknown>) {
  const at = new Date(String(b.send_at))
  if (Number.isNaN(at.getTime())) throw new Error('Pick when to send it.')
  if (at.getTime() < Date.now() + 30_000) throw new Error('Pick a time in the future.')
  const { data: acc } = await admin.from('admin_mail_accounts').select('id').eq('id', String(b.account_id ?? '')).maybeSingle()
  if (!acc) throw new Error('Pick the mailbox to send from.')
  const to = splitList(b.to)
  if (!to.length) throw new Error('Add at least one email in To.')
  const bad = [...to, ...splitList(b.cc), ...splitList(b.bcc)].find((x) => !isEmail(x))
  if (bad) throw new Error(`“${bad}” isn't an email address.`)
  const { action: _a, send_at: _s, ...payload } = b
  const { error } = await admin.from('admin_mail_outbox').insert({
    account_id: acc.id,
    send_at: at.toISOString(),
    to_text: to.join(', ').slice(0, 300),
    subject: clean(String(b.subject ?? '')) || null,
    snippet: snippetOf(String(b.text ?? ''), null),
    payload,
    created_by: userId,
  })
  if (error) throw new Error(error.message)
  return { scheduled: true, send_at: at.toISOString() }
}

/** sends the scheduled emails that are due (each one taken once, even if two runs overlap) */
async function sendDue(admin: SupabaseClient) {
  const { data: due } = await admin
    .from('admin_mail_outbox')
    .select('id')
    .eq('status', 'pending')
    .lte('send_at', new Date().toISOString())
    .order('send_at')
    .limit(10)
  let sent = 0
  for (const d of due ?? []) {
    const { data: row } = await admin
      .from('admin_mail_outbox')
      .update({ status: 'sending' })
      .eq('id', d.id)
      .eq('status', 'pending')
      .select('id, payload, created_by')
      .maybeSingle()
    if (!row) continue
    try {
      const r = await send(admin, row.created_by ?? '', row.payload as Record<string, unknown>)
      await admin.from('admin_mail_outbox').update({ status: 'sent', sent_at: new Date().toISOString(), thread_id: r.thread_id, error: null }).eq('id', row.id)
      sent++
    } catch (e) {
      await admin.from('admin_mail_outbox').update({ status: 'failed', error: (e as Error).message }).eq('id', row.id)
    }
  }
  // one stuck in "sending" (the run stopped part-way) is tried again after 10 minutes
  await admin
    .from('admin_mail_outbox')
    .update({ status: 'pending' })
    .eq('status', 'sending')
    .lt('send_at', new Date(Date.now() - 10 * 60_000).toISOString())
  return sent
}

// ---------- mark read ----------
async function markRead(admin: SupabaseClient, threadId: string) {
  const { data: rows } = await admin
    .from('admin_mail_messages')
    .update({ is_read: true })
    .eq('thread_id', threadId)
    .eq('folder', 'inbox')
    .eq('is_read', false)
    .select('account_id, uid')
  await admin.rpc('admin_mail_refresh_thread', { p_thread: threadId })
  const uids = (rows ?? []).map((r) => r.uid as number | null).filter((u): u is number => !!u)
  if (!uids.length) return
  // on the server too (best effort)
  const { data: acc } = await admin.from('admin_mail_accounts').select('*').eq('id', rows![0].account_id).maybeSingle()
  if (!acc) return
  try {
    const imap = imapOf(await connOf(admin, acc as Account))
    await imap.connect()
    try {
      const lock = await imap.getMailboxLock('INBOX')
      try {
        await imap.messageFlagsAdd(uids.join(','), ['\\Seen'], { uid: true })
      } finally {
        lock.release()
      }
    } finally {
      await imap.logout().catch(() => undefined)
    }
  } catch {
    /* the server keeps it unread; BizDock shows it read */
  }
}

// ---------- entry ----------
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return fail('Use POST', 405)
  const url = Deno.env.get('SUPABASE_URL')!
  const admin = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })
  const b = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const action = String(b.action ?? '')

  // the cron: every enabled mailbox
  const cron = req.headers.get('x-cron-secret')
  if (cron) {
    const { data: secret } = await admin.rpc('workflow_cron_secret')
    if (!secret || cron !== secret) return fail('Not allowed', 401)
    if (action !== 'sync') return fail('Unknown action')
    const scheduledSent = await sendDue(admin)
    return json({ scheduled_sent: scheduledSent, accounts: await syncAll(admin) })
  }

  // a person: platform owners only
  const asCaller = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } },
    auth: { persistSession: false },
  })
  const { data: me } = await asCaller.auth.getUser()
  if (!me.user) return fail('Please log in again.', 401)
  // a workspace's Email page (tenant_id), else BizDock admin
  const tenantId = b.tenant_id ? String(b.tenant_id) : null
  const manage = action === 'save' || action === 'test'
  if (tenantId) {
    const { data: may } = await asCaller.rpc('mail_can', { p_tenant: tenantId, p_what: manage ? 'manage' : 'use' })
    if (!may) return fail(manage ? 'You need “System Connections” access to add or change mailboxes.' : 'You don’t have access to Email.', 403)
  } else {
    const { data: owner } = await admin.from('platform_owners').select('user_id').eq('user_id', me.user.id).maybeSingle()
    if (!owner) return fail('Only BizDock admins can use Email.', 403)
  }
  /** a mailbox of this workspace (or, in the admin, one of BizDock's own) */
  const mine = async (accountId: unknown) => {
    if (!accountId) return false
    const { data } = await admin.from('admin_mail_accounts').select('tenant_id').eq('id', String(accountId)).maybeSingle()
    return !!data && ((data.tenant_id as string | null) ?? null) === tenantId
  }
  const mineMessage = async (messageId: unknown) => {
    if (!messageId) return true
    const { data } = await admin.from('admin_mail_messages').select('account_id').eq('id', String(messageId)).maybeSingle()
    return !!data && (await mine(data.account_id))
  }

  try {
    if (action === 'save') {
      const id = b.id ? String(b.id) : null
      const email = clean(String(b.email ?? '')).toLowerCase()
      if (!isEmail(email)) return fail('Enter the mailbox email, like support@bizdock.in.')
      const provider = ['cpanel', 'gmail', 'zoho', 'zoho_in', 'yahoo', 'other'].includes(String(b.provider)) ? String(b.provider) : 'cpanel'
      const fields = {
        provider,
        email,
        display_name: clean(String(b.display_name ?? '')) || null,
        username: clean(String(b.username ?? '')) || email,
        imap_host: clean(String(b.imap_host ?? '')).toLowerCase(),
        imap_port: Number(b.imap_port) || 993,
        smtp_host: clean(String(b.smtp_host ?? '')).toLowerCase(),
        smtp_port: Number(b.smtp_port) || 465,
        signature: String(b.signature ?? '').trim() || null,
      }
      if (!fields.imap_host || !fields.smtp_host) return fail('Enter the incoming (IMAP) and outgoing (SMTP) server.')
      if (id && !(await mine(id))) return fail('Mailbox not found.', 404)
      let password = String(b.password ?? '')
      if (!password && id) {
        const { data } = await admin.from('admin_mail_secrets').select('password').eq('account_id', id).maybeSingle()
        password = (data?.password as string) ?? ''
      }
      if (!password) return fail('Enter the mailbox password.')
      await testConn({ ...fields, password })
      let row
      if (id) {
        const { data, error } = await admin
          .from('admin_mail_accounts')
          .update({ ...fields, status: 'connected', last_error: null, updated_at: new Date().toISOString() })
          .eq('id', id)
          .select('*')
          .single()
        if (error) throw new Error(error.message)
        row = data
      } else {
        const { data, error } = await admin.from('admin_mail_accounts').insert({ ...fields, tenant_id: tenantId, created_by: me.user.id }).select('*').single()
        if (error) throw new Error(error.message.includes('duplicate') ? 'This mailbox is already added.' : error.message)
        row = data
      }
      const { error: se } = await admin
        .from('admin_mail_secrets')
        .upsert({ account_id: row.id, password, updated_at: new Date().toISOString() })
      if (se) throw new Error(se.message)
      // first look at the mailbox straight away
      const [first] = await syncAll(admin, row.id)
      return json({ account: row, added: first?.added ?? 0, sync_error: first?.error ?? null })
    }
    if (action === 'test') {
      if (!(await mine(b.id))) return fail('Mailbox not found.', 404)
      const { data: acc } = await admin.from('admin_mail_accounts').select('*').eq('id', String(b.id ?? '')).maybeSingle()
      if (!acc) return fail('Mailbox not found.', 404)
      await testConn(await connOf(admin, acc as Account))
      await admin.from('admin_mail_accounts').update({ status: 'connected', last_error: null }).eq('id', acc.id)
      return json({ ok: true })
    }
    if (action === 'sync') {
      if (b.account_id && !(await mine(b.account_id))) return fail('Mailbox not found.', 404)
      await sendDue(admin)
      return json({ accounts: await syncAll(admin, b.account_id ? String(b.account_id) : undefined, tenantId) })
    }
    if (action === 'send' && (!(await mine(b.account_id)) || !(await mineMessage(b.reply_to)) || !(await mineMessage(b.forward_of)))) return fail('Pick the mailbox to send from.')
    if (action === 'send') return json(b.send_at ? await schedule(admin, me.user.id, b) : await send(admin, me.user.id, b))
    if (action === 'read') {
      const { data: th } = await admin.from('admin_mail_threads').select('account_id').eq('id', String(b.thread_id ?? '')).maybeSingle()
      if (!th || !(await mine(th.account_id))) return fail('Conversation not found.', 404)
      await markRead(admin, String(b.thread_id ?? ''))
      return json({ ok: true })
    }
    return fail('Unknown action')
  } catch (e) {
    return fail((e as Error).message || 'Something went wrong.')
  }
})
