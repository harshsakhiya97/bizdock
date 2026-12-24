// Direct Meta WhatsApp Cloud API (no BSP in between).
// Settings (platform level, set by admin):
//   meta_wa_token     - long-lived token with whatsapp_business_messaging + whatsapp_business_management
//   meta_wa_phone_id  - Phone number ID of the sending number
//   meta_wa_waba_id   - WhatsApp Business Account ID (for templates)
// The token never goes to the browser. It is put in once through a one-time import code.
import crypto from 'node:crypto';
import { all, get, run, getSetting, setSetting, logActivity } from './db.js';

const GRAPH = 'https://graph.facebook.com/v21.0';
const DEFAULT_PHONE_ID = '624331570764118'; // +91 77770 87641  Viral Sakhiya | Pride Educare
const DEFAULT_WABA_ID = '2099761027346688';

export function cloudConn() {
  return {
    token: getSetting('meta_wa_token') || '',
    phoneId: getSetting('meta_wa_phone_id') || DEFAULT_PHONE_ID,
    wabaId: getSetting('meta_wa_waba_id') || DEFAULT_WABA_ID,
  };
}
export const cloudConnected = () => !!cloudConn().token;

async function graph(method, path, body, token) {
  const t = token || cloudConn().token;
  if (!t) return { status: 400, json: { error: { message: 'Meta WhatsApp is not connected yet.' } } };
  let res;
  try {
    res = await fetch(`${GRAPH}/${path}`, {
      method,
      headers: { Authorization: `Bearer ${t}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30000),
    });
  } catch {
    return { status: 502, json: { error: { message: 'Could not reach Meta. Please try again.' } } };
  }
  let json;
  try { json = await res.json(); } catch { json = {}; }
  return { status: res.status, json };
}

const toNumber = (phone) => String(phone || '').replace(/\D/g, '').replace(/^0+/, '').replace(/^(?=[6-9]\d{9}$)/, '91');

// components: Meta format, e.g. [{ type:'body', parameters:[{type:'text', text:'Ravi'}] }]
export async function cloudTemplateTo(phone, template, { lang = 'en', components = [] } = {}) {
  const c = cloudConn();
  const body = { messaging_product: 'whatsapp', to: toNumber(phone), type: 'template', template: { name: template, language: { code: lang } } };
  if (components.length) body.template.components = components;
  const { status, json } = await graph('POST', `${c.phoneId}/messages`, body);
  const err = status >= 300 || json.error ? json.error?.error_user_msg || json.error?.message || `Meta HTTP ${status}` : null;
  await logOut(c.phoneId, body.to, json.messages?.[0]?.id, 'template', template, err);
  if (err) return { ok: false, error: err };
  return { ok: true, id: json.messages?.[0]?.id };
}

async function logOut(phoneId, to, msgId, kind, text, err) {
  try {
    await run('INSERT INTO wac_messages (direction, phone_id, wa_id, msg_id, kind, text, status, error) VALUES (?,?,?,?,?,?,?,?)', ['out', phoneId, to, msgId || null, kind, String(text || '').slice(0, 4000), err ? 'failed' : 'accepted', err]);
  } catch (e) { console.error('wac log', e.message); }
}

// Free text reply (only inside 24 hours after the customer's last message).
export async function cloudTextTo(phone, text) {
  const c = cloudConn();
  const body = { messaging_product: 'whatsapp', to: toNumber(phone), type: 'text', text: { body: String(text).slice(0, 4000) } };
  const { status, json } = await graph('POST', `${c.phoneId}/messages`, body);
  const err = status >= 300 || json.error ? json.error?.error_user_msg || json.error?.message || `Meta HTTP ${status}` : null;
  await logOut(c.phoneId, body.to, json.messages?.[0]?.id, 'text', text, err);
  return err ? { ok: false, error: err } : { ok: true, id: json.messages?.[0]?.id };
}

// Incoming webhook body from Meta: new messages and delivery statuses.
async function onWebhook(body) {
  for (const e of body?.entry || []) {
    for (const ch of e.changes || []) {
      const v = ch.value || {};
      const pid = v.metadata?.phone_number_id || null;
      const names = Object.fromEntries((v.contacts || []).map((x) => [x.wa_id, x.profile?.name || '']));
      for (const m of v.messages || []) {
        const kind = m.type;
        const text = m.text?.body || m.button?.text || m.interactive?.button_reply?.title || m.interactive?.list_reply?.title || m[kind]?.caption || '';
        const media = m.image?.id || m.video?.id || m.audio?.id || m.document?.id || m.sticker?.id || null;
        if (await get('SELECT 1 AS x FROM wac_messages WHERE msg_id=?', [m.id])) continue;
        await run('INSERT INTO wac_messages (direction, phone_id, wa_id, name, msg_id, kind, text, media_id, status, raw) VALUES (?,?,?,?,?,?,?,?,?,?)', ['in', pid, m.from, names[m.from] || '', m.id, kind, text, media, 'received', JSON.stringify(m).slice(0, 4000)]);
      }
      for (const st of v.statuses || []) {
        const err = st.errors?.[0] ? `${st.errors[0].code}: ${st.errors[0].title || st.errors[0].message || ''}` : null;
        await run("UPDATE wac_messages SET status=?, error=COALESCE(?, error), updated_at=datetime('now') WHERE msg_id=?", [st.status, err, st.id]);
      }
    }
  }
}

export async function cloudTemplates() {
  const c = cloudConn();
  const out = [];
  let path = `${c.wabaId}/message_templates?fields=name,status,category,language,components&limit=100`;
  for (let i = 0; i < 10 && path; i++) {
    const { json } = await graph('GET', path);
    if (json.error) throw new Error(json.error.message);
    out.push(...(json.data || []));
    path = json.paging?.next ? json.paging.next.replace(`${GRAPH}/`, '') : null;
  }
  return out;
}

export function registerWaCloud(app, { admin, HttpError }) {
  const w = (fn) => async (req, res, next) => { try { await fn(req, res); } catch (e) { next(e); } };

  // Meta webhook: GET = verification handshake, POST = messages and statuses.
  app.get('/api/wacloud/webhook', (req, res) => {
    const vt = getSetting('meta_wa_verify') || '';
    if (req.query['hub.mode'] === 'subscribe' && vt && req.query['hub.verify_token'] === vt) return res.type('text/plain').send(String(req.query['hub.challenge'] || ''));
    res.sendStatus(403);
  });
  app.post('/api/wacloud/webhook', async (req, res) => {
    try { await onWebhook(req.body); } catch (e) { console.error('wac webhook', e.message); }
    res.sendStatus(200);
  });
  app.get('/api/admin/wacloud/messages', admin, w(async (_req, res) => {
    res.json({ messages: await all('SELECT id, direction, phone_id, wa_id, name, msg_id, kind, text, media_id, status, error, created_at, updated_at FROM wac_messages ORDER BY id DESC LIMIT 200') });
  }));
  app.post('/api/admin/wacloud/reply', admin, w(async (req, res) => {
    res.json(await cloudTextTo(req.body?.phone, String(req.body?.text || '')));
  }));

  // Admin makes a one-time code (valid 15 minutes) so the token can be posted straight from Meta's page.
  app.post('/api/admin/wacloud/import-code', admin, w(async (_req, res) => {
    const code = crypto.randomBytes(16).toString('hex');
    await setSetting('meta_wa_import_code', `${code}:${Date.now() + 15 * 60e3}`);
    res.json({ code });
  }));

  app.post('/api/wacloud/import', w(async (req, res) => {
    const [code, exp] = String(getSetting('meta_wa_import_code') || '').split(':');
    if (!code || Date.now() > Number(exp) || String(req.body?.code || '') !== code) throw new HttpError(403, 'Code expired or wrong.');
    const token = String(req.body?.token || '').trim();
    const phoneId = String(req.body?.phoneId || DEFAULT_PHONE_ID).replace(/\D/g, '');
    const wabaId = String(req.body?.wabaId || DEFAULT_WABA_ID).replace(/\D/g, '');
    if (!/^EAA[A-Za-z0-9]{50,}$/.test(token)) throw new HttpError(400, 'That does not look like a Meta token.');
    const { json } = await graph('GET', `${phoneId}?fields=display_phone_number,verified_name`, null, token);
    if (json.error) throw new HttpError(400, `Meta: ${json.error.message}`);
    await setSetting('meta_wa_token', token);
    await setSetting('meta_wa_phone_id', phoneId);
    await setSetting('meta_wa_waba_id', wabaId);
    await setSetting('meta_wa_import_code', '');
    try { await logActivity(null, null, 'wacloud_connected', `${json.display_phone_number} ${json.verified_name}`); } catch {}
    res.json({ ok: true, number: json.display_phone_number, name: json.verified_name });
  }));

  app.get('/api/admin/wacloud', admin, w(async (_req, res) => {
    const c = cloudConn();
    if (!c.token) return res.json({ connected: false });
    const { json } = await graph('GET', `${c.phoneId}?fields=display_phone_number,verified_name,quality_rating,messaging_limit_tier,status`);
    res.json({ connected: !json.error, error: json.error?.message, phone: json, phoneId: c.phoneId, wabaId: c.wabaId });
  }));

  app.post('/api/admin/wacloud/test', admin, w(async (req, res) => {
    const r = await cloudTemplateTo(req.body?.phone, String(req.body?.template || ''), { lang: req.body?.lang || 'en', components: Array.isArray(req.body?.components) ? req.body.components : [] });
    res.json(r);
  }));
}
