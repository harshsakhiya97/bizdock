// Outside data for Sara: Apify (Instagram), YouTube Data API, Google News RSS, NewsData.io,
// plus media download and a small thumbnail cache (Instagram image links expire after a while).
import { Buffer } from 'node:buffer';
import { env } from '../runtime.js';
import crypto from 'node:crypto';
import { run, getSetting, setSetting } from '../db.js';
const J = (v, d) => { try { return v ? JSON.parse(v) : d; } catch { return d; } };
import { getObject, putObject } from '../storage.js';
import { cfg } from './config.js';
import { JobError } from '../jobs.js';
import { inOno } from '../keyscope.js';
import { oiApifyGuard } from '../oi-cost.js';


const logUse = async (provider, what, units, ok = 1) => { try { await run(`INSERT INTO sara_api_usage (provider, what, units, ok${inOno() ? ', oi' : ''}) VALUES (?,?,?,?${inOno() ? ',1' : ''})`, [provider, what, units, ok]); } catch {} };

// Test hooks: point these at a mock server (never set them in normal use).
const APIFY = env('SARA_APIFY_BASE') || 'https://api.apify.com';
const YT = env('SARA_YT_BASE') || 'https://www.googleapis.com';
const GRAPH = env('SARA_GRAPH_BASE') || 'https://graph.facebook.com/v23.0';
const GNEWS = env('SARA_GNEWS_BASE') || 'https://news.google.com';

const FEEDS = env('SARA_FEEDS_BASE') || '';
const viaFeeds = (u) => (FEEDS ? `${FEEDS}/feed?u=${encodeURIComponent(u)}` : u);

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';

async function http(url, { method = 'GET', headers = {}, body, timeoutMs = 60000 } = {}) {
  try {
    const res = await fetch(url, { method, headers, body, signal: AbortSignal.timeout(timeoutMs) });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { status: res.status, ok: res.ok, text, json, headers: res.headers };
  } catch (e) {
    return { status: 0, ok: false, text: '', json: null, err: e?.name === 'TimeoutError' ? 'timeout' : e?.message || 'network' };
  }
}

// ================= APIFY =================
const apifyToken = () => cfg('apify_token');
function apifyErr(r) {
  if (r.status === 0) return new JobError(`Could not reach Apify (${r.err}).`, { retry: true });
  const m = r.json?.error?.message || '';
  if (r.status === 401) return new JobError('Apify token is not valid. Admin: check it in Admin > Sara.');
  if (r.status === 402 || /credit|limit|usage/i.test(m)) return new JobError(`Apify account is out of credit or over its limit. ${m}`);
  if (r.status === 429 || r.status >= 500) return new JobError(`Apify is busy (${r.status}). Will retry.`, { retry: true });
  return new JobError(`Apify error ${r.status}${m ? ': ' + m : ''}`);
}
// Master switch: Apify can be switched off in Admin > Sara without removing the token.
export const apifyOn = () => !!apifyToken() && !!cfg('apify_enabled');
export const apifyHasToken = () => !!apifyToken();
function needApify() {
  if (!apifyToken()) throw new JobError('Apify token is not set. Admin: add it in Admin > Sara > API keys.');
  if (!cfg('apify_enabled')) throw new JobError('Apify is switched off (Admin > Sara). Only Meta is used right now.');
}

// opts.token: use another Apify account (Tara has its own); opts.force: ignore the Sara on/off switch.
export async function apifySync(actor, input, timeoutSec = 140, opts = {}) {
  const token = opts.token || apifyToken();
  if (opts.force) { if (!token) throw new JobError('Apify token is not set.'); } else needApify();
  await oiApifyGuard(); // OnO's daily / monthly Apify limit
  const r = await http(`${APIFY}/v2/acts/${actor}/run-sync-get-dataset-items?clean=true&timeout=${timeoutSec - 10}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(input), timeoutMs: (timeoutSec + 15) * 1000,
  });
  if (!r.ok) { await logUse('apify', actor, 0, 0); throw apifyErr(r); }
  const items = Array.isArray(r.json) ? r.json : [];
  await logUse('apify', actor, items.length);
  return items;
}
// opts.force: run even when Sara's Apify switch is off (OnO Listening has its own switch)
export async function apifyStart(actor, input, opts = {}) {
  if (opts.force) { if (!apifyToken()) throw new JobError('Apify token is not set.'); } else needApify();
  await oiApifyGuard(); // OnO's daily / monthly Apify limit
  const r = await http(`${APIFY}/v2/acts/${actor}/runs`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apifyToken()}` }, body: JSON.stringify(input), timeoutMs: 40000,
  });
  if (!r.ok) throw apifyErr(r);
  const d = r.json?.data || {};
  if (!d.id) throw new JobError('Apify did not start the run.', { retry: true });
  return { runId: d.id, datasetId: d.defaultDatasetId };
}
export async function apifyRun(runId) {
  const r = await http(`${APIFY}/v2/actor-runs/${encodeURIComponent(runId)}`, { headers: { Authorization: `Bearer ${apifyToken()}` }, timeoutMs: 30000 });
  if (!r.ok) throw apifyErr(r);
  return { status: r.json?.data?.status || '', datasetId: r.json?.data?.defaultDatasetId, usd: Number(r.json?.data?.usageTotalUsd) || 0 };
}
export const PROFILE_FIELDS = 'ok,errorCode,username,fullName,biography,profilePicUrl,profilePicUrlHD,followersCount,followsCount,postsCount,businessCategoryName,verified,private,error';
export async function apifyAbort(runId) {
  await http(`${APIFY}/v2/actor-runs/${encodeURIComponent(runId)}/abort`, { method: 'POST', headers: { Authorization: `Bearer ${apifyToken()}` }, timeoutMs: 20000 }).catch(() => {});
}
export async function apifyItems(datasetId, actor = 'dataset', fields = '') {
  const r = await http(`${APIFY}/v2/datasets/${encodeURIComponent(datasetId)}/items?clean=true&format=json${fields ? `&fields=${encodeURIComponent(fields)}` : ''}`, { headers: { Authorization: `Bearer ${apifyToken()}` }, timeoutMs: 120000 });
  if (!r.ok) throw apifyErr(r);
  const items = Array.isArray(r.json) ? r.json : [];
  await logUse('apify', actor, items.length);
  return items;
}
export async function apifyTest(token) {
  const r = await http(`${APIFY}/v2/users/me`, { headers: { Authorization: `Bearer ${token}` }, timeoutMs: 20000 });
  if (!r.ok) throw new Error(r.status === 401 ? 'Token is not valid.' : `Apify error ${r.status || r.err}`);
  const d = r.json?.data || {};
  return `${d.username || 'account'} (${d.plan?.id || d.plan || 'plan ?'})`;
}

// ================= META: Instagram Business Discovery (free, official) =================
// Reads followers / bio of any Instagram Business or Creator account through our own Instagram professional account.
// Personal accounts and handles that do not exist come back as "missing".
export const metaReady = () => !!(cfg('meta_ig_token') && cfg('meta_ig_user_id'));
const META_FIELDS = 'username,name,biography,profile_picture_url,followers_count,follows_count,media_count';
const RATE_CODES = new Set([4, 17, 32, 613, 80002]);
// Way back without a deploy (26 Dec 2026): ono.settings oi_meter = 'old' (one limit for all), oi_fields = 'old' (all fields),
// oi_aud_form = 'old' (audience asked with last_14_days first).
const isOld = (k) => getSetting(k) === 'old';
const logCall = (what, units, code) => logUse('meta_call', code ? `${what} err ${code}` : what, units, code ? 0 : 1); // every question to Meta, for calls and failed calls a day
// Whole-app usage (X-App-Usage), a meter of its own: only the Business Discovery reader looks at it.
let appUse = { pct: 0, at: 0 };
export const appUsage = () => (Date.now() - appUse.at < 60 * 60e3 ? appUse : J(getSetting('oi_app_use'), null) || appUse);
function noteApp(u, by) {
  if (!u) return;
  appUse = { calls: u.call_count || 0, time: u.total_time || 0, cpu: u.total_cputime || 0, pct: Math.max(u.call_count || 0, u.total_time || 0, u.total_cputime || 0), at: Date.now(), by };
  setSetting('oi_app_use', JSON.stringify(appUse)).catch(() => {});
}
const batchApp = (list) => { let top = null; for (const x of list || []) { const h = (x?.headers || []).find((y) => String(y.name).toLowerCase() === 'x-app-usage'); if (h) try { const u = JSON.parse(h.value); if (!top || Math.max(u.call_count, u.total_time, u.total_cputime) >= Math.max(top.call_count, top.total_time, top.total_cputime)) top = u; } catch {} } return top; };
// A real limit from Meta: wait 30 minutes, then 1, 2 and at most 4 hours. Reset by the first answer. Our own stop: 15 minutes.
export const coolStep = () => Number(getSetting('meta_cooldown_step') || 0);
async function coolDown(real, some = false) { // some: Meta answered part of the batch, so the waiting starts at 30 minutes again
  if (isOld('oi_meter')) return setSetting('meta_cooldown_until', String(Date.now() + 30 * 60e3)).catch(() => {});
  const step = !real ? coolStep() : some ? 1 : Math.min(4, coolStep() + 1);
  if (real) await setSetting('meta_cooldown_step', String(step)).catch(() => {});
  await setSetting('meta_cooldown_until', String(Date.now() + (real ? 30 * 2 ** (step - 1) : 15) * 60e3)).catch(() => {});
}
// After a cooldown, check with ONE cheap call that Meta's hourly window has room again before sending a batch
// (a batch sent too early is refused but still fills the window, which kept the limit from ever resetting).
async function metaRoomAgain(token, igId) {
  const until = Number(getSetting('meta_cooldown_until') || 0);
  if (!until) return true;
  if (Date.now() < until) return false;
  const r = await http(`${GRAPH}/${encodeURIComponent(igId)}?fields=id&access_token=${encodeURIComponent(token)}`, { timeoutMs: 20000 });
  noteMetaUsage(r, 0);
  let pct = 0;
  try { const u = JSON.parse(r.headers?.get?.('x-app-usage') || '{}'); pct = Math.max(u.call_count || 0, u.total_time || 0, u.total_cputime || 0); } catch {}
  if ((!r.ok && RATE_CODES.has(r.json?.error?.code)) || pct >= 80) {
    await setSetting('meta_cooldown_until', String(Date.now() + 20 * 60 * 1000));
    return false;
  }
  await setSetting('meta_cooldown_until', '0');
  return true;
}
// Keeps Meta's own usage numbers (percent of the hourly limit used) so Admin can see how much room is left.
function noteMetaUsage(r, accounts) {
  try {
    const app = JSON.parse(r.headers?.get?.('x-app-usage') || 'null');
    const buc = JSON.parse(r.headers?.get?.('x-business-use-case-usage') || 'null');
    const bucPct = buc ? Math.max(0, ...Object.values(buc).flat().map((x) => Math.max(x.call_count || 0, x.total_time || 0, x.total_cputime || 0))) : null;
    const appPct = app ? Math.max(app.call_count || 0, app.total_time || 0, app.total_cputime || 0) : null;
    setSetting('meta_usage_last', JSON.stringify({ at: Date.now(), accounts, app: appPct, buc: bucPct, rawApp: app, rawBuc: buc })).catch(() => {});
  } catch {}
}
// captions > 0: also bring the captions of the latest N posts (same call, no extra cost), for the niche fit check.
export async function metaProfiles(usernames, { token = cfg('meta_ig_token'), igId = cfg('meta_ig_user_id'), captions = 0 } = {}) {
  const out = { found: [], missing: [], limited: false, error: '' };
  const list = [...new Set(usernames.map((u) => String(u || '').replace(/^@/, '').toLowerCase().trim()).filter((u) => /^[a-z0-9._]{1,30}$/.test(u)))];
  if (!token || !igId) { out.missing = list; out.error = 'not set'; return out; }
  // Meta allows about 200 lookups an hour for our app. When it says the limit is (nearly) used, wait 30 minutes.
  if (!(await metaRoomAgain(token, igId))) { out.missing = list; out.limited = true; out.cooling = true; return out; }
  const cool = () => setSetting('meta_cooldown_until', String(Date.now() + 30 * 60 * 1000)).catch(() => {});
  for (let i = 0; i < list.length; i += 50) {
    const part = list.slice(i, i + 50);
    if (out.limited) { out.missing.push(...part); continue; }
    const extra = captions > 0 ? `,media.limit(${captions}){caption}` : '';
    const batch = part.map((u) => ({ method: 'GET', relative_url: `${igId}?fields=business_discovery.username(${u}){${META_FIELDS}${extra}}` }));
    const r = await http(GRAPH, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ access_token: token, batch: JSON.stringify(batch), include_headers: 'false' }).toString(), timeoutMs: 60000 });
    noteMetaUsage(r, part.length);
    try { const u = JSON.parse(r.headers?.get?.('x-app-usage') || '{}'); if (Math.max(u.call_count || 0, u.total_time || 0, u.total_cputime || 0) >= 90) { out.limited = true; await cool(); } } catch {}
    if (!r.ok || !Array.isArray(r.json)) {
      const e = r.json?.error || {};
      if (RATE_CODES.has(e.code)) { out.limited = true; await cool(); }
      else out.error = e.message || `Meta error ${r.status || r.err}`;
      out.missing.push(...part);
      if (e.code === 190) throw new JobError('Meta (Instagram) token has expired or is not valid. Admin: update it in Admin > Sara.');
      continue;
    }
    r.json.forEach((res, k) => {
      let body = null;
      try { body = JSON.parse(res?.body || 'null'); } catch {}
      const b = body?.business_discovery;
      if (res?.code === 200 && b) {
        out.found.push({ username: String(b.username || part[k]).toLowerCase(), fullName: b.name || '', biography: b.biography || '', profilePicUrl: b.profile_picture_url || '', followersCount: b.followers_count, followsCount: b.follows_count, postsCount: b.media_count, private: false, source: 'meta', recentCaptions: (b.media?.data || []).map((m) => String(m.caption || '').replace(/\s+/g, ' ').slice(0, 110)).filter(Boolean) });
      } else {
        if (RATE_CODES.has(body?.error?.code)) out.limited = true;
        out.missing.push(part[k]);
      }
    });
  }
  if (out.limited) await cool();
  return out;
}
// Reels of Business / Creator accounts through Meta (free): views, likes, comments, caption, date, link, thumbnail and
// (when the owner allows downloads) the video file. Personal accounts, unknown handles and rate limits come back as "missing"
// so the caller can use Apify for those.
const META_MEDIA = 'id,caption,like_count,comments_count,view_count,timestamp,permalink,media_url,thumbnail_url,media_type,media_product_type';
// profile: true also returns followers / bio of each account in the same call (OnO Intelligence).
export async function metaReels(usernames, { limit = 12, sinceSec = 0, profile = false, token = cfg('meta_ig_token'), igId = cfg('meta_ig_user_id') } = {}) {
  const out = { reels: [], found: [], missing: [], limited: false, error: '', profiles: {} };
  const list = [...new Set(usernames.map((u) => String(u || '').replace(/^@/, '').toLowerCase().trim()).filter((u) => /^[a-z0-9._]{1,30}$/.test(u)))];
  if (!token || !igId) { out.missing = list; out.error = 'not set'; return out; }
  if (!(await metaRoomAgain(token, igId))) { out.missing = list; out.limited = true; return out; }
  let own = false; // our own stop (the app is nearly full), not a limit from Meta
  const slim = !isOld('oi_fields'), media = slim ? 'caption,like_count,comments_count,view_count,timestamp,permalink,media_type,media_product_type' : META_MEDIA; // the video and picture links are not used by OnO
  // photos and carousels come in the same list, so ask for more posts than reels needed
  const n = Math.min(50, Math.max(6, Math.round(limit * 2)));
  for (let i = 0; i < list.length; i += 25) {
    const part = list.slice(i, i + 25);
    if (out.limited) { out.missing.push(...part); continue; }
    const batch = part.map((u) => ({ method: 'GET', relative_url: `${igId}?fields=business_discovery.username(${u}){${profile ? META_FIELDS : 'username'},media.limit(${n}){${media}}}` }));
    const r = await http(GRAPH, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ access_token: token, batch: JSON.stringify(batch), include_headers: isOld('oi_meter') ? 'false' : 'true' }).toString(), timeoutMs: 90000 });
    noteMetaUsage(r, part.length);
    let top = null; try { top = JSON.parse(r.headers?.get?.('x-app-usage') || 'null'); } catch {}
    noteApp(top || (Array.isArray(r.json) ? batchApp(r.json) : null), 'bd');
    if (Date.now() - appUse.at < 5000 && appUse.pct >= 90) { out.limited = true; own = true; }
    if (!r.ok || !Array.isArray(r.json)) {
      const e = r.json?.error || {};
      await logCall('bd', part.length, e.code || r.status || 'network');
      if (RATE_CODES.has(e.code)) { out.limited = true; out.real = e.code; } else out.error = e.message || `Meta error ${r.status || r.err}`;
      out.missing.push(...part);
      continue;
    }
    const bad = {};
    r.json.forEach((res, k) => {
      let body = null;
      try { body = JSON.parse(res?.body || 'null'); } catch {}
      const b = body?.business_discovery;
      if (res?.code !== 200 || !b) { const code = body?.error?.code || res?.code || 'empty'; bad[code] = (bad[code] || 0) + 1; if (RATE_CODES.has(code)) { out.limited = true; out.real = code; } out.missing.push(part[k]); return; }
      const user = String(b.username || part[k]).toLowerCase();
      out.found.push(user);
      if (profile) out.profiles[user] = { followers: b.followers_count, following: b.follows_count, posts: b.media_count, name: b.name || '', bio: b.biography || '', pic: b.profile_picture_url || '' };
      for (const m of b.media?.data || []) {
        if (m.media_product_type !== 'REELS' && m.media_type !== 'VIDEO') continue;
        const sc = (String(m.permalink || '').match(/\/(?:reels?|p)\/([A-Za-z0-9_-]+)/) || [])[1];
        const taken = Math.round(Date.parse(m.timestamp) / 1000) || 0;
        if (!sc || (sinceSec && taken && taken < sinceSec)) continue;
        out.reels.push({
          shortcode: sc.slice(0, 40), username: user, taken_at: taken, caption: String(m.caption || '').slice(0, 2200),
          thumb: String(m.thumbnail_url || ''), video_url: String(m.media_url || ''), audio_url: '', duration: 0,
          views: int(m.view_count), likes: Math.max(0, int(m.like_count)), comments: Math.max(0, int(m.comments_count)), shares: 0, music: '', source: 'meta',
        });
      }
    });
    const lost = Object.values(bad).reduce((x, y) => x + y, 0);
    if (part.length > lost) await logCall('bd', part.length - lost);
    for (const [code, x] of Object.entries(bad)) await logCall('bd', x, code);
  }
  out.own = own; out.app = appUse.at ? appUse.pct : null;
  if (out.limited) await coolDown(!own || !!out.real, out.found.length > 0);
  else if (!out.error && coolStep()) await setSetting('meta_cooldown_step', '0');
  await logUse('meta', 'reels', out.found.length, out.found.length ? 1 : 0).catch(() => {});
  return out;
}
// Reel length from the video file itself: the first 64 KB of an Instagram MP4 holds the "mvhd" box
// (timescale + duration). One small download per reel, no API call. 0 when it cannot be read.
export async function mp4Duration(url, timeoutMs = 12000) {
  if (!/^https?:\/\//.test(String(url || ''))) return 0;
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { headers: { Range: 'bytes=0-65535', 'User-Agent': 'Mozilla/5.0' }, signal: ctl.signal });
    if (!r.ok) return 0;
    const b = new Uint8Array(await r.arrayBuffer());
    for (let i = 0; i + 40 < b.length; i++) {
      if (b[i] !== 0x6d || b[i + 1] !== 0x76 || b[i + 2] !== 0x68 || b[i + 3] !== 0x64) continue; // "mvhd"
      const v = new DataView(b.buffer, b.byteOffset + i + 4);
      const ver = v.getUint8(0);
      const scale = ver === 1 ? v.getUint32(20) : v.getUint32(12);
      const dur = ver === 1 ? Number(v.getBigUint64(24)) : v.getUint32(16);
      return scale ? Math.round((dur / scale) * 10) / 10 : 0;
    }
    return 0;
  } catch { return 0; } finally { clearTimeout(t); }
}
// ===== Meta Creator Discovery (Instagram creator marketplace API): keyword search of creators =====
export const creatorApiReady = () => !!(cfg('meta_cm_token') && cfg('meta_cm_ig_id') && cfg('sara_creator_api'));
const insight = (it, name) => Number((it.insights?.data || []).find((x) => x.name === name)?.total_value?.value) || 0;
export async function metaCreators({ query, min = 0, max = 0, country = 'IN', pages = 2 }) {
  const token = cfg('meta_cm_token');
  const igId = cfg('meta_cm_ig_id');
  if (!token || !igId) return [];
  const p = new URLSearchParams({ query: String(query || '').slice(0, 80), creator_countries: JSON.stringify([country]), fields: 'id,username,biography,country,insights,profile_picture_url,is_account_verified', limit: '50', access_token: token });
  if (min) p.set('creator_min_followers', String(min));
  if (max) p.set('creator_max_followers', String(max));
  let url = `${GRAPH}/${encodeURIComponent(igId)}/creator_marketplace_creators?${p}`;
  const out = [];
  for (let i = 0; i < pages && url; i++) {
    const r = await http(url, { timeoutMs: 30000 });
    noteCm(r);
    await logCall('find', 1, r.ok ? 0 : r.json?.error?.code || r.status || 'network');
    if (!r.ok) {
      await logUse('meta', 'creators', 0, 0);
      const e = r.json?.error || {};
      if (e.code === 190) throw new JobError('Meta Creator Discovery token has expired. Admin: update it in Admin > Sara.');
      throw new JobError(e.message || `Meta error ${r.status || r.err}`);
    }
    for (const it of r.json?.data || []) {
      const test = /mocked creator data/i.test(it.biography || '');
      if (test && !cfg('sara_creator_api_test')) continue;
      const u = String(it.username || '').toLowerCase();
      if (!u) continue;
      out.push({ username: u, bio: String(it.biography || ''), pic: String(it.profile_picture_url || ''), verified: it.is_account_verified ? 1 : 0, followers: insight(it, 'total_followers'),
        reach: insight(it, 'creator_reach'), engaged: insight(it, 'creator_engaged_accounts'), interaction: insight(it, 'reels_interaction_rate'), hook: insight(it, 'reels_hook_rate'), test });
    }
    url = r.json?.paging?.next || '';
  }
  await logUse('meta', 'creators', out.length);
  return out;
}
// One page of the marketplace search with filters only (no word): creators of India, up to 100 on a page
export async function metaHarvestPage(params, after, limit = 100) {
  const p = new URLSearchParams({ creator_countries: '["IN"]', ...params, fields: 'id,username,biography,insights.metrics(total_followers),profile_picture_url,is_account_verified', limit: String(limit), ...(after ? { after } : {}), access_token: cfg('meta_cm_token') });
  const r = await http(`${GRAPH}/${encodeURIComponent(cfg('meta_cm_ig_id'))}/creator_marketplace_creators?${p}`, { timeoutMs: 45000 });
  noteCm(r);
  const e = r.json?.error || {};
  await logCall('harvest', 1, r.ok ? 0 : e.code || r.status || 'network');
  if (!r.ok) return { rows: [], after: '', error: `${e.message || `Meta error ${r.status || r.err}`}${e.code ? ` (code ${e.code})` : ''}`, limit: RATE_CODES.has(e.code), fatal: [10, 190, 200].includes(e.code) || RATE_CODES.has(e.code) };
  let next = '';
  if (r.json?.paging?.next) try { next = new URL(r.json.paging.next).searchParams.get('after') || r.json.paging.cursors?.after || ''; } catch {}
  const rows = (r.json?.data || []).filter((it) => it.username && !/mocked creator data/i.test(it.biography || '')).map((it) => ({ u: String(it.username).toLowerCase(), bio: String(it.biography || '').slice(0, 700), pic: String(it.profile_picture_url || ''), v: it.is_account_verified ? 1 : 0, f: insight(it, 'total_followers') }));
  return { rows, after: next, error: '', limit: false, fatal: false };
}
// How full Meta's hourly window is for the creator marketplace. Meta counts three things (calls, time, CPU) and stops the whole
// app when ANY of them is full, so all three are kept. Admin > OnO Intelligence shows them.
let cmUse = { pct: 0, heavy: false, at: 0 }, cmSaved = 0;
export const cmUsage = () => (Date.now() - cmUse.at < 15 * 60 * 1000 ? cmUse : { pct: 0, heavy: cmUse.heavy, at: 0 });
function noteCm(r) {
  try {
    const head = (k) => JSON.parse(r.headers?.get?.(k) || 'null');
    const app = head('x-app-usage'), buc = Object.values(head('x-business-use-case-usage') || {}).flat(), e = r.json?.error, hit = !!e && RATE_CODES.has(e.code);
    if (!app && !buc.length && !hit) return;
    const ig = buc.filter((x) => x.type === 'instagram'), mp = buc.filter((x) => x.type === 'creator_marketplace'), split = !isOld('oi_meter');
    if (split) { noteApp(app, 'cm'); if (!ig.length && !hit) return; } // the Instagram account's own meter decides here, the app's meter is for Business Discovery
    const all = (split ? ig : [app, ...buc]).filter(Boolean), top = (k) => Math.max(0, ...all.map((x) => Number(x[k]) || 0));
    const calls = top('call_count'), time = top('total_time'), cpu = top('total_cputime'), back = Math.max(0, ...buc.map((x) => Number(x.estimated_time_to_regain_access) || 0));
    cmUse = { calls, time, cpu, back, pct: Math.max(calls, time, cpu), heavy: Math.max(time, cpu) > calls, at: Date.now(), ...(split && mp.length ? { market: { calls: mp[0].call_count, cpu: mp[0].total_cputime } } : {}), hit: hit ? `${e.message || ''} (code ${e.code}${e.error_subcode ? `, ${e.error_subcode}` : ''})` : '' };
    if (hit || cmUse.pct >= 85 || Date.now() - cmSaved > 15000) { cmSaved = Date.now(); setSetting('oi_meta_use', JSON.stringify(cmUse)).catch(() => {}); }
  } catch {}
}
// One question about one creator to the creator marketplace (limit: 5,000 an hour, separate from Business Discovery).
async function cmRead(username, fields, what = 'other') {
  const p = new URLSearchParams({ username, fields, access_token: cfg('meta_cm_token') });
  const r = await http(`${GRAPH}/${encodeURIComponent(cfg('meta_cm_ig_id'))}/creator_marketplace_creators?${p}`, { timeoutMs: 40000 });
  noteCm(r);
  const e = r.json?.error || {};
  await logCall(what, 1, r.ok ? 0 : e.code || r.status || 'network');
  if (r.ok) return { row: r.json?.data?.[0] || null, code: 0, error: '', fatal: false };
  return { row: null, code: e.code || r.status || -1, error: `${e.message || `Meta error ${r.status || r.err}`}${e.code ? ` (code ${e.code})` : ''}`, fatal: [10, 190, 200].includes(e.code) || RATE_CODES.has(e.code), limit: RATE_CODES.has(e.code) };
}
// Is this Creator Marketplace token good? (asks about one well-known account)
export async function metaCmTest(token, igId = cfg('meta_cm_ig_id')) {
  if (!igId) throw new Error('Add the Instagram account ID too.');
  const r = await http(`${GRAPH}/${encodeURIComponent(igId)}/creator_marketplace_creators?${new URLSearchParams({ username: 'virat.kohli', fields: 'id,username', access_token: token })}`, { timeoutMs: 30000 });
  const e = r.json?.error;
  if (r.ok || e?.code === 210) return 'Creator Marketplace works';
  if (e && RATE_CODES.has(e.code)) return "the token is accepted. Meta's hourly limit is used up right now.";
  throw new Error(e?.message || `Meta error ${r.status || r.err}`);
}
const HIDDEN = 210; // "User not visible": this creator is not shown to us, asking in another way does not help
// Latest posts of one creator from the creator marketplace: views, likes, comments, and the brand tagged as partner.
export async function metaCreatorMedia(username, posts = 30) {
  const metric = (o, name) => { const x = (o?.insights?.data || []).find((d) => d.name === name); const v = x?.total_value?.value ?? x?.values?.[0]?.value; return v == null ? null : Number(v); };
  const slim = !isOld('oi_fields'), media = `${slim ? '' : 'id,'}creation_time,caption,permalink,${slim ? '' : 'media_type,'}insights.metrics(views,likes,comments)`;
  let x = await cmRead(username, `id,${slim ? '' : 'username,'}biography,profile_picture_url,insights.metrics(total_followers),recent_media.limit(${cmUse.heavy || slim ? Math.min(18, posts) : posts}){${media},tagged_brand}`, 'posts');
  if (!x.row && x.code && !x.fatal && x.code !== HIDDEN) x = await cmRead(username, `id,username,biography,recent_media{${media}}`, 'posts again');
  await logUse('meta', 'creator_media', 1, x.row ? 1 : 0);
  const m = x.row?.recent_media, list = Array.isArray(m) ? m : m?.data || [];
  const time = (t) => (/^\d+$/.test(String(t ?? '')) ? Number(t) : Math.round(Date.parse(t) / 1000) || 0);
  const brand = (b) => String((Array.isArray(b) ? b[0] : b)?.username || (Array.isArray(b) ? b[0] : b)?.name || (typeof b === 'string' ? b : '')).replace(/^@/, '').toLowerCase();
  return { error: x.error, fatal: x.fatal, limit: !!x.limit, empty: (!x.row && !x.code) || x.code === HIDDEN, test: /mocked creator data/i.test(x.row?.biography || ''), raw: list.length ? JSON.stringify(list[0]).slice(0, 300) : x.row ? JSON.stringify(x.row).slice(0, 200) : '',
    followers: metric(x.row, 'total_followers'), bio: x.row?.biography || '', pic: x.row?.profile_picture_url || '',
    posts: list.map((p) => ({ link: p.permalink || '', at: time(p.creation_time), caption: String(p.caption || ''), views: metric(p, 'views') || 0, likes: metric(p, 'likes') || 0, comments: metric(p, 'comments') || 0, brand: brand(p.tagged_brand) })).filter((p) => p.views > 0 && p.at) };
}
// Who engages with one creator (gender, age, cities) and the brands they worked with, from the creator marketplace.
// fatal = the whole connection has a problem (permission, token, limit), so the caller should stop.
// rows look like { dimension_values: ['F'], value: 120 }, at different depths and with other key names for some metrics
function dimRows(o, acc = []) {
  if (Array.isArray(o)) o.forEach((x) => dimRows(x, acc));
  else if (o && typeof o === 'object') {
    const dim = Array.isArray(o.dimension_values) ? o.dimension_values.at(-1) : o.dimension_value ?? o.dimension ?? o.key ?? o.breakdown_value ?? null;
    const val = o.value ?? o.percentage ?? o.count;
    if (dim != null && typeof dim !== 'object' && val != null && Number.isFinite(Number(val))) acc.push([String(dim), Number(val)]);
    else Object.values(o).forEach((x) => dimRows(x, acc));
  }
  return acc;
}
// Up to 25 creators in one question (`usernames`). Names that are not in the marketplace are simply left out of the answer. Posts do not
// come this way (Meta gives them only for one `username`), profile and audience do.
export const BULK = 25;
async function cmBulk(names, fields, what) {
  const r = await http(`${GRAPH}/${encodeURIComponent(cfg('meta_cm_ig_id'))}/creator_marketplace_creators?${new URLSearchParams({ usernames: JSON.stringify(names.slice(0, BULK)), fields: `id,username,${fields}`, limit: String(BULK), access_token: cfg('meta_cm_token') })}`, { timeoutMs: 60000 });
  noteCm(r);
  const e = r.json?.error || {};
  await logCall(what, 1, r.ok ? 0 : e.code || r.status || 'network');
  if (!r.ok) return { rows: new Map(), error: `${e.message || `Meta error ${r.status || r.err}`}${e.code ? ` (code ${e.code})` : ''}`, limit: RATE_CODES.has(e.code), fatal: [10, 190, 200].includes(e.code) || RATE_CODES.has(e.code) };
  return { rows: new Map((r.json?.data || []).map((x) => [String(x.username || '').toLowerCase(), x])), error: '', limit: false, fatal: false };
}
export async function metaBulkCheck(names) {
  const x = await cmBulk(names, 'biography,is_account_verified,insights.metrics(total_followers)', 'check 25');
  return { ...x, rows: new Map([...x.rows].map(([u, r]) => [u, { bio: String(r.biography || ''), verified: r.is_account_verified ? 1 : 0, followers: insight(r, 'total_followers') || 0 }])) };
}
// gender, age and cities of up to 25 creators: three questions in all. Map: username -> { gender, age, cities }
export async function metaBulkAudience(names) {
  const out = new Map(names.map((n) => [n, { gender: [], age: [], cities: [] }]));
  for (const [key, b] of [['gender', 'gender'], ['age', 'age'], ['cities', 'top_cities']]) {
    const x = await cmBulk(names, `insights.metrics(creator_engaged_accounts).period(overall).time_range(this_month).breakdown(${b})`, 'audience 25');
    if (x.error) return { rows: out, error: x.error, limit: x.limit, fatal: x.fatal };
    for (const [u, r] of x.rows) if (out.has(u)) out.get(u)[key] = dimRows(r.insights);
  }
  await logUse('meta', 'creator_audience', 3);
  return { rows: out, error: '', limit: false, fatal: false };
}
export async function metaPartners(username) {
  const x = await cmRead(username, 'id,past_brand_partnership_partners', 'brands'), p = x.row?.past_brand_partnership_partners;
  return { error: x.error, fatal: x.fatal, limit: !!x.limit, hidden: x.code === HIDDEN, partners: (Array.isArray(p) ? p : p?.data || []).map((y) => String(y?.username || y?.name || (typeof y === 'string' ? y : ''))).filter(Boolean).slice(0, 15) };
}
export async function metaCreatorDetail(username, form = getSetting('oi_aud_form')) {
  const out = { gender: [], age: [], cities: [], partners: [], error: '', fatal: false, empty: false, raw: '' };
  let code = 0;
  const read = async (fields, what = 'audience') => {
    const x = await cmRead(username, fields, what);
    code = x.code; if (x.error) out.error = x.error; if (x.fatal) out.fatal = true;
    if (x.row?.insights && !out.raw) out.raw = JSON.stringify(x.row.insights).slice(0, 300); // shown to the admin when nothing could be read from it
    return x.row;
  };
  const rows = (o) => dimRows(o);
  // One question per call, so a field Meta refuses does not spoil the others. If the full form is refused, the short form is tried.
  const by = async (b) => {
    if (form !== 'old') { // Meta allows only this_month with a breakdown: one question, no refused first try
      const m = await read(`id,insights.metrics(creator_engaged_accounts).period(overall).time_range(this_month).breakdown(${b})`);
      if (code === HIDDEN) out.hidden = true;
      return rows(m?.insights);
    }
    const a = await read(`id,insights.metrics(creator_engaged_accounts).period(overall).time_range(last_14_days).breakdown(${b})`);
    if (code === HIDDEN) out.hidden = true;
    if (a || out.fatal || !code || out.hidden) return rows(a?.insights);
    const x = await read(`id,insights.metrics(creator_engaged_accounts).breakdown(${b})`);
    if (x) out.error = '';
    return rows(x?.insights);
  };
  const first = await read(isOld('oi_fields') ? 'id,username,biography,past_brand_partnership_partners' : 'id,past_brand_partnership_partners', 'brands') || (code && code !== HIDDEN && !out.fatal ? await read('id,username,biography') : null);
  if (!first) { out.empty = !code; out.hidden = code === HIDDEN; return out; }
  if (/mocked creator data/i.test(first.biography || '')) { out.error = 'Meta sends test data only: the app needs Advanced Access'; return out; }
  const partners = first.past_brand_partnership_partners;
  out.partners = (Array.isArray(partners) ? partners : partners?.data || []).map((x) => String(x?.username || x?.name || (typeof x === 'string' ? x : ''))).filter(Boolean).slice(0, 15);
  out.gender = await by('gender');
  if (out.fatal || !out.gender.length) return out;
  out.age = await by('age');
  if (!out.fatal) out.cities = await by('top_cities');
  await logUse('meta', 'creator_audience', 3);
  return out;
}
export async function metaTest(token, igId = cfg('meta_ig_user_id')) {
  if (!igId) throw new Error('Add "Instagram account ID" first.');
  const r = await http(`${GRAPH}/${encodeURIComponent(igId)}?fields=username,followers_count&access_token=${encodeURIComponent(token)}`, { timeoutMs: 20000 });
  if (!r.ok) throw new Error(r.json?.error?.message || `Meta error ${r.status || r.err}`);
  const probe = await metaProfiles(['instagram'], { token, igId });
  if (probe.cooling || probe.limited) return `@${r.json.username} works. Meta's hourly limit is used up right now, so lookups wait about 30 minutes.`;
  if (!probe.found.length) throw new Error(`Account @${r.json.username} works, but Business Discovery failed${probe.error ? `: ${probe.error}` : ''}. Check the token has instagram_basic, instagram_manage_insights and pages_read_engagement.`);
  return `@${r.json.username} (${Number(r.json.followers_count || 0).toLocaleString('en-IN')} followers), Business Discovery works`;
}

const int = (v) => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : 0);

export function normProfile(it) {
  if (!it || it.ok === false || it.error || it.errorCode) return null;
  const username = String(it.username || '').toLowerCase();
  if (!username) return null;
  return {
    username,
    full_name: String(it.fullName || it.full_name || '').slice(0, 160),
    bio: String(it.biography || it.bio || '').slice(0, 600),
    pic: String(it.profilePicUrlHD || it.profilePicUrl || ''),
    followers: int(it.followersCount ?? it.followers),
    following: int(it.followsCount ?? it.following),
    posts: int(it.postsCount ?? it.posts),
    category: String(it.businessCategoryName || it.category || '').slice(0, 120),
    verified: it.verified ? 1 : 0,
    is_private: it.private ? 1 : 0,
  };
}

export function normReel(it) {
  let sc = String(it.shortCode || it.shortcode || it.code || '');
  if (!sc && it.url) { const m = String(it.url).match(/\/(?:reels?|p)\/([A-Za-z0-9_-]+)/); if (m) sc = m[1]; }
  if (!sc) return null;
  const isVideo = !!it.videoUrl || String(it.type || '').toLowerCase() === 'video' || it.videoPlayCount || it.videoViewCount;
  if (!isVideo) return null;
  const ts = it.timestamp ?? it.takenAt ?? 0;
  const taken = Number.isFinite(Number(ts)) ? Number(ts) : Math.round(Date.parse(ts) / 1000) || 0;
  const music = it.musicInfo ? [it.musicInfo.song_name, it.musicInfo.artist_name].filter(Boolean).join(' - ') : '';
  return {
    shortcode: sc.slice(0, 40),
    username: String(it.ownerUsername || it.owner?.username || '').toLowerCase(),
    taken_at: taken,
    caption: String(it.caption || '').slice(0, 2200),
    thumb: String(it.displayUrl || it.thumbnailUrl || ''),
    video_url: String(it.videoUrl || ''),
    audio_url: String(it.audioUrl || ''),
    duration: Number(it.videoDuration) || 0,
    views: Math.max(int(it.videoPlayCount), int(it.videoViewCount)),
    likes: Math.max(0, int(it.likesCount)),
    comments: Math.max(0, int(it.commentsCount)),
    shares: Math.max(0, int(it.sharesCount ?? it.reshareCount ?? it.shareCount)),
    music: music.slice(0, 250),
  };
}

export const cleanIgUsername = (s) => {
  let u = String(s || '').trim();
  const m = u.match(/instagram\.com\/([A-Za-z0-9._]+)/i);
  if (m) u = m[1];
  u = u.replace(/^@/, '').replace(/[/?#].*$/, '').toLowerCase();
  if (['reel', 'reels', 'p', 'stories', 'explore'].includes(u)) return '';
  return /^[a-z0-9._]{1,30}$/.test(u) ? u : '';
};
export const igShortcodeFromUrl = (s) => String(s || '').match(/instagram\.com\/(?:[A-Za-z0-9._]+\/)?(?:reels?|p)\/([A-Za-z0-9_-]+)/i)?.[1] || '';

// ================= YOUTUBE =================
const ytKey = () => cfg('youtube_api_key');
export const ytReady = () => !!ytKey();
async function yt(pathAndQuery, units = 1) {
  if (!ytKey()) throw new JobError('YouTube API key is not set. Admin: add it in Admin > Sara > API keys.');
  const r = await http(`${YT}/youtube/v3/${pathAndQuery}${pathAndQuery.includes('?') ? '&' : '?'}key=${encodeURIComponent(ytKey())}`, { timeoutMs: 30000 });
  await logUse('youtube', pathAndQuery.split('?')[0], units, r.ok ? 1 : 0);
  if (!r.ok) {
    const m = r.json?.error?.message || r.err || `HTTP ${r.status}`;
    if (r.status === 403 && /quota/i.test(m)) throw new JobError('YouTube daily quota is used up. It resets at midnight Pacific time.');
    throw new JobError(`YouTube error: ${m}`, { retry: r.status === 0 || r.status >= 500 });
  }
  return r.json;
}
export async function ytTest(key) {
  const r = await http(`${YT}/youtube/v3/videos?part=id&chart=mostPopular&regionCode=IN&maxResults=1&key=${encodeURIComponent(key)}`, { timeoutMs: 20000 });
  if (!r.ok) throw new Error(r.json?.error?.message || `HTTP ${r.status || r.err}`);
  return 'OK';
}

export function isoDur(s) {
  const m = String(s || '').match(/P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
  if (!m) return 0;
  return (+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0);
}

export function parseYtChannelInput(s) {
  const t = String(s || '').trim();
  let m = t.match(/(UC[A-Za-z0-9_-]{22})/);
  if (m) return { id: m[1] };
  m = t.match(/youtube\.com\/@([A-Za-z0-9._-]+)/i) || t.match(/^@?([A-Za-z0-9._-]{3,60})$/);
  if (m) return { handle: '@' + m[1] };
  return null;
}

export async function ytChannel(input) {
  const p = parseYtChannelInput(input);
  if (!p) throw new JobError('That does not look like a YouTube channel link or @handle.');
  const q = p.id ? `id=${p.id}` : `forHandle=${encodeURIComponent(p.handle)}`;
  const d = await yt(`channels?part=snippet,statistics,contentDetails&${q}`);
  const c = d.items?.[0];
  if (!c) throw new JobError('No YouTube channel found for that link / handle.');
  return {
    channel_id: c.id,
    handle: c.snippet?.customUrl || p.handle || '',
    title: c.snippet?.title || '',
    thumb: c.snippet?.thumbnails?.medium?.url || c.snippet?.thumbnails?.default?.url || '',
    subscribers: int(c.statistics?.subscriberCount),
    videos: int(c.statistics?.videoCount),
    views: int(c.statistics?.viewCount),
    uploads: c.contentDetails?.relatedPlaylists?.uploads || '',
  };
}

function normYtVideo(v) {
  return {
    video_id: v.id,
    channel_id: v.snippet?.channelId || '',
    channel_title: v.snippet?.channelTitle || '',
    title: String(v.snippet?.title || '').slice(0, 300),
    description: String(v.snippet?.description || '').slice(0, 3000),
    published_at: Math.round(Date.parse(v.snippet?.publishedAt || 0) / 1000) || 0,
    duration_sec: isoDur(v.contentDetails?.duration),
    views: int(v.statistics?.viewCount),
    likes: int(v.statistics?.likeCount),
    comments: int(v.statistics?.commentCount),
    thumb: v.snippet?.thumbnails?.high?.url || v.snippet?.thumbnails?.medium?.url || '',
  };
}

export async function ytVideosById(ids) {
  const out = [];
  for (let i = 0; i < ids.length; i += 50) {
    const d = await yt(`videos?part=snippet,statistics,contentDetails&id=${ids.slice(i, i + 50).join(',')}`);
    for (const v of d.items || []) out.push(normYtVideo(v));
  }
  return out;
}
export async function ytUploads(uploadsPlaylist, max = 15) {
  const d = await yt(`playlistItems?part=contentDetails&maxResults=${Math.min(50, max)}&playlistId=${encodeURIComponent(uploadsPlaylist)}`);
  const ids = (d.items || []).map((x) => x.contentDetails?.videoId).filter(Boolean);
  return ids.length ? ytVideosById(ids) : [];
}
// All uploads newer than sinceSec (pages of 50, newest first), up to maxVideos. For the owner's own report.
export async function ytUploadsSince(uploadsPlaylist, sinceSec, maxVideos = 300) {
  const out = [];
  let token = '';
  for (let page = 0; page < Math.ceil(maxVideos / 50); page++) {
    const d = await yt(`playlistItems?part=contentDetails&maxResults=50&playlistId=${encodeURIComponent(uploadsPlaylist)}${token ? '&pageToken=' + token : ''}`);
    const ids = (d.items || []).map((x) => x.contentDetails?.videoId).filter(Boolean);
    if (!ids.length) break;
    const vids = await ytVideosById(ids);
    out.push(...vids);
    const oldest = Math.min(...(d.items || []).map((x) => Date.parse(x.contentDetails?.videoPublishedAt || '') / 1000 || Infinity));
    if (!d.nextPageToken || oldest < sinceSec) break;
    token = d.nextPageToken;
  }
  return out;
}
// The newest uploads of a channel: ids and dates only (1 unit), so the videos of many channels can be asked 50 at a time
export async function ytUploadIds(uploadsPlaylist, max = 30) {
  const d = await yt(`playlistItems?part=contentDetails&maxResults=${Math.min(50, max)}&playlistId=${encodeURIComponent(uploadsPlaylist)}`);
  return (d.items || []).map((x) => ({ id: x.contentDetails?.videoId, t: Date.parse(x.contentDetails?.videoPublishedAt || '') / 1000 || 0 })).filter((x) => x.id);
}
export async function ytChannelsById(ids) {
  const out = [];
  ids = [...new Set(ids)].filter((x) => /^UC[\w-]{22}$/.test(x || ''));
  for (let i = 0; i < ids.length; i += 50) {
    const d = await yt(`channels?part=snippet,statistics,contentDetails&id=${ids.slice(i, i + 50).join(',')}`);
    for (const c of d.items || []) out.push({ channel_id: c.id, handle: c.snippet?.customUrl || '', title: c.snippet?.title || '', description: String(c.snippet?.description || '').slice(0, 700), country: c.snippet?.country || '', thumb: c.snippet?.thumbnails?.medium?.url || c.snippet?.thumbnails?.default?.url || '', subscribers: c.statistics?.hiddenSubscriberCount ? 0 : int(c.statistics?.subscriberCount), videos: int(c.statistics?.videoCount), uploads: c.contentDetails?.relatedPlaylists?.uploads || '' });
  }
  return out;
}
// The channel with exactly this @name (1 unit), or null
export async function ytByHandle(name) {
  const c = (await yt(`channels?part=snippet,statistics&forHandle=${encodeURIComponent('@' + name)}`)).items?.[0];
  return c ? { channel_id: c.id, handle: c.snippet?.customUrl || '', title: c.snippet?.title || '', description: String(c.snippet?.description || '').slice(0, 700), country: c.snippet?.country || '', thumb: c.snippet?.thumbnails?.medium?.url || c.snippet?.thumbnails?.default?.url || '', subscribers: c.statistics?.hiddenSubscriberCount ? 0 : int(c.statistics?.subscriberCount), videos: int(c.statistics?.videoCount) } : null;
}
export async function ytSearchChannels(q, max = 25) {
  const d = await yt(`search?part=snippet&type=channel&regionCode=IN&maxResults=${Math.min(50, max)}&q=${encodeURIComponent(q)}`, 100);
  // YouTube refuses the whole list when one id is malformed or repeated: keep only real channel ids, once each
  const ids = [...new Set((d.items || []).map((x) => x.id?.channelId || x.snippet?.channelId))].filter((x) => /^UC[\w-]{22}$/.test(x || '')).slice(0, 50);
  if (!ids.length) return [];
  const c = await yt(`channels?part=snippet,statistics,contentDetails&id=${ids.join(',')}`);
  return (c.items || []).map((x) => ({
    channel_id: x.id, handle: x.snippet?.customUrl || '', title: x.snippet?.title || '', thumb: x.snippet?.thumbnails?.medium?.url || x.snippet?.thumbnails?.default?.url || '',
    subscribers: int(x.statistics?.subscriberCount), videos: int(x.statistics?.videoCount), uploads: x.contentDetails?.relatedPlaylists?.uploads || '',
    description: String(x.snippet?.description || '').slice(0, 200),
    igHandles: [...String(x.snippet?.description || '').matchAll(/instagram\.com\/([A-Za-z0-9._]{2,30})/gi)].map((m) => m[1].toLowerCase()).filter((u) => !['p', 'reel', 'reels', 'stories', 'explore', 'accounts'].includes(u)),
  }));
}
export async function ytTrending(region = 'IN', max = 50) {
  const d = await yt(`videos?part=snippet,statistics,contentDetails&chart=mostPopular&regionCode=${region}&maxResults=${Math.min(50, max)}`);
  return (d.items || []).map(normYtVideo);
}
export const ytVideoIdFromUrl = (s) => String(s || '').match(/(?:v=|youtu\.be\/|shorts\/|embed\/)([A-Za-z0-9_-]{11})/)?.[1] || (/^[A-Za-z0-9_-]{11}$/.test(String(s || '').trim()) ? String(s).trim() : '');

// ================= NEWS =================
const decode = (s) => String(s || '')
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/<[^>]+>/g, ' ')
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, ' ')
  .replace(/\s+/g, ' ').trim();

export async function googleNews(keyword, { lang = 'en-IN', max = 15 } = {}) {
  const hl = lang;
  const url = `${GNEWS}/rss/search?q=${encodeURIComponent(keyword + ' when:3d')}&hl=${hl}&gl=IN&ceid=IN:${hl.split('-')[0]}`;
  const r = await http(url, { headers: { 'User-Agent': UA }, timeoutMs: 20000 });
  await logUse('google_news', 'rss', 1, r.ok ? 1 : 0);
  if (!r.ok) return [];
  const items = [];
  for (const m of r.text.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const x = m[1];
    const tag = (t) => decode((x.match(new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`)) || [])[1]);
    const title = tag('title');
    if (!title) continue;
    items.push({ title, url: tag('link'), source: tag('source'), published_at: Math.round(Date.parse(tag('pubDate')) / 1000) || 0, snippet: tag('description').slice(0, 300) });
    if (items.length >= max) break;
  }
  return items;
}

// Fact check: headlines for a search written in Google News words (when:14d, site:...). ok = false when Google did not answer.
export async function newsSearch(q, max = 12) {
  const r = await http(`${GNEWS}/rss/search?q=${encodeURIComponent(q)}&hl=en-IN&gl=IN&ceid=IN:en`, { headers: { 'User-Agent': UA }, timeoutMs: 20000 });
  await logUse('google_news', 'rss', 1, r.ok ? 1 : 0);
  const list = [];
  for (const m of r.ok ? r.text.matchAll(/<item>([\s\S]*?)<\/item>/g) : []) {
    const tag = (t) => decode((m[1].match(new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`)) || [])[1]);
    if (tag('title') && list.length < max) list.push({ title: tag('title'), url: tag('link'), source: tag('source'), published_at: Math.round(Date.parse(tag('pubDate')) / 1000) || 0 });
  }
  return Object.assign(list, { ok: r.ok });
}

// ---- extra trend sources (all free) ----
function parseRss(text, max) {
  const items = [];
  for (const m of String(text || '').matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/g)) {
    const x = m[1];
    const tag = (t) => decode((x.match(new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`)) || [])[1] || '').replace(/^<!\[CDATA\[|\]\]>$/g, '').trim();
    const title = tag('title');
    if (!title) continue;
    items.push({ title, url: tag('link'), published_at: Math.round(Date.parse(tag('pubDate')) / 1000) || 0, snippet: tag('description').replace(/<[^>]+>/g, ' ').slice(0, 300), traffic: tag('ht:approx_traffic') });
    if (items.length >= max) break;
  }
  return items;
}
// Any RSS feed (finance news sites, RBI, SEBI ...)
export async function rssFeed(url, source, max = 15) {
  const r = await http(viaFeeds(url), { headers: { 'User-Agent': UA }, timeoutMs: 15000 });
  await logUse('rss', source, 1, r.ok ? 1 : 0);
  if (!r.ok) return [];
  return parseRss(r.text, max).map((x) => ({ ...x, source }));
}
// Google Trends: what India is searching today
export async function googleTrendsIN(max = 20) {
  const r = await http(viaFeeds('https://trends.google.com/trending/rss?geo=IN'), { headers: { 'User-Agent': UA }, timeoutMs: 15000 });
  await logUse('google_trends', 'daily', 1, r.ok ? 1 : 0);
  if (!r.ok) return [];
  return parseRss(r.text, max).map((x) => ({ ...x, source: 'Google Trends India', snippet: `${x.traffic ? `${x.traffic} searches. ` : ''}${x.snippet}` }));
}
// Reddit: top posts of the week. Reddit blocks anonymous calls from most servers, so with a free Reddit app
// (client id + secret, set by the admin) it uses the official OAuth API; without one it tries the public JSON.
let redditPending = null;
async function redditToken() {
  const id = cfg('reddit_client_id'), secret = cfg('reddit_client_secret');
  if (!id || !secret) return '';
  const c = J(getSetting('sara_reddit_token'), null);
  if (c && c.id === id && c.exp > Date.now() / 1000 + 60) return c.token;
  if (!redditPending) redditPending = newRedditToken(id, secret).finally(() => { redditPending = null; });
  return redditPending;
}
async function newRedditToken(id, secret) {
  const r = await http(viaFeeds('https://www.reddit.com/api/v1/access_token'), {
    method: 'POST', body: 'grant_type=client_credentials', timeoutMs: 15000,
    headers: { Authorization: 'Basic ' + Buffer.from(`${id}:${secret}`).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'aiemp-trends/1.0' },
  });
  if (!r.ok || !r.json?.access_token) throw new Error(r.json?.error || `HTTP ${r.status || r.err}`);
  await setSetting('sara_reddit_token', JSON.stringify({ id, token: r.json.access_token, exp: Math.round(Date.now() / 1000) + (r.json.expires_in || 3600) }));
  return r.json.access_token;
}
export async function redditTop(sub, max = 12) {
  let tok = '';
  try { tok = await redditToken(); } catch {}
  const url = tok ? `https://oauth.reddit.com/r/${sub}/top?t=week&limit=${max}&raw_json=1` : `https://www.reddit.com/r/${sub}/top.json?t=week&limit=${max}`;
  const r = await http(viaFeeds(url), { headers: { 'User-Agent': 'aiemp-trends/1.0', ...(tok ? { Authorization: `Bearer ${tok}` } : {}) }, timeoutMs: 15000 });
  await logUse('reddit', sub, 1, r.ok ? 1 : 0);
  if (!r.ok || !r.json?.data?.children) return [];
  return r.json.data.children.map((c) => c.data).filter((d) => d && !d.over_18).map((d) => ({
    title: decode(d.title), url: `https://www.reddit.com${d.permalink}`, source: `Reddit r/${sub}`, published_at: Math.round(d.created_utc || 0),
    snippet: `${d.score} upvotes, ${d.num_comments} comments. ${decode(String(d.selftext || '')).slice(0, 200)}`,
  }));
}
// Public posts for a keyword. Needs the free Reddit app key: Reddit refuses anonymous searches from servers.
export const redditReady = () => !!(cfg('reddit_client_id') && cfg('reddit_client_secret'));
export async function redditSearch(q, max = 40) {
  const tok = await redditToken();
  if (!tok) return [];
  const r = await http(viaFeeds(`https://oauth.reddit.com/search?q=${encodeURIComponent(q)}&sort=new&t=week&limit=${max}&raw_json=1`), { headers: { 'User-Agent': 'aiemp-trends/1.0', Authorization: `Bearer ${tok}` }, timeoutMs: 15000 });
  await logUse('reddit', 'search', 1, r.ok ? 1 : 0);
  if (!r.ok) throw new Error(`Reddit error ${r.status || r.err}`);
  return (r.json?.data?.children || []).map((c) => c.data).filter((d) => d && !d.over_18).map((d) => ({ url: `https://www.reddit.com${d.permalink}`, id: d.id, author: d.author || '', title: decode(d.title), text: decode(String(d.selftext || '')).slice(0, 1500), at: Math.round(d.created_utc || 0), likes: d.score || 0, comments: d.num_comments || 0, place: `r/${d.subreddit}` }));
}
// X (Twitter) official recent search: last 7 days. Needs a paid X API bearer token.
export async function xSearch(token, q, max = 50) {
  const p = new URLSearchParams({ query: `${q} -is:retweet`, max_results: String(Math.min(100, Math.max(10, max))), 'tweet.fields': 'created_at,lang,public_metrics,author_id', expansions: 'author_id', 'user.fields': 'username,location' });
  const r = await http(`https://api.x.com/2/tweets/search/recent?${p}`, { headers: { Authorization: `Bearer ${token}` }, timeoutMs: 20000 });
  await logUse('x', 'search', 1, r.ok ? 1 : 0);
  if (!r.ok) throw new Error(`X error: ${r.json?.detail || r.json?.title || r.status || r.err}`);
  const users = new Map((r.json?.includes?.users || []).map((u) => [u.id, u]));
  return (r.json?.data || []).map((t) => { const u = users.get(t.author_id), m = t.public_metrics || {}; return { url: `https://x.com/${u?.username || 'i'}/status/${t.id}`, id: t.id, author: u?.username || '', title: '', text: t.text || '', at: Math.round(Date.parse(t.created_at) / 1000) || 0, likes: m.like_count || 0, comments: m.reply_count || 0, reach: m.impression_count || null, place: u?.location || '' }; });
}
// Newest videos for a keyword (100 quota units) and the comments of one video (1 unit).
export async function ytSearchVideos(q, max = 15) {
  const d = await yt(`search?part=snippet&type=video&regionCode=IN&order=date&maxResults=${max}&publishedAfter=${new Date(Date.now() - 14 * 864e5).toISOString()}&q=${encodeURIComponent(q)}`, 100);
  const ids = [...new Set((d.items || []).map((x) => x.id?.videoId).filter(Boolean))];
  return ids.length ? ytVideosById(ids) : [];
}
export async function ytComments(videoId, max = 50) {
  const d = await yt(`commentThreads?part=snippet&order=relevance&textFormat=plainText&maxResults=${max}&videoId=${encodeURIComponent(videoId)}`);
  return (d.items || []).map((x) => ({ id: x.id, ...(x.snippet?.topLevelComment?.snippet || {}) })).map((c) => ({ id: c.id, author: c.authorDisplayName || '', text: c.textDisplay || c.textOriginal || '', at: Math.round(Date.parse(c.publishedAt) / 1000) || 0, likes: c.likeCount || 0 }));
}
// Public Telegram channel, its own web page (t.me/s/<channel>), searched for a word. No key needed.
export async function telegramSearch(channel, q) {
  const ch = String(channel).replace(/^@|^https?:\/\/t\.me\/(s\/)?/g, '').replace(/[/?#].*$/, '');
  if (!/^[A-Za-z0-9_]{4,40}$/.test(ch)) throw new Error(`Not a Telegram channel name: ${channel}`);
  const r = await http(`https://t.me/s/${ch}?q=${encodeURIComponent(q)}`, { headers: { 'User-Agent': 'Mozilla/5.0 aiemp-listen' }, timeoutMs: 20000 });
  await logUse('telegram', 'search', 1, r.ok ? 1 : 0);
  if (!r.ok) throw new Error(`Telegram ${ch}: error ${r.status || r.err}`);
  return parseTelegram(String(r.text || ''), ch);
}
export function parseTelegram(html, ch) {
  const out = [];
  for (const part of html.split('class="tgme_widget_message_wrap').slice(1)) {
    const post = (part.match(/data-post="([^"]+)"/) || [])[1];
    const text = (part.match(/class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/) || [])[1];
    if (!post || !text) continue;
    const at = Date.parse((part.match(/datetime="([^"]+)"/) || [])[1] || '');
    const v = (part.match(/tgme_widget_message_views">([^<]+)</) || [])[1] || '';
    const views = Math.round(parseFloat(v) * (/K/i.test(v) ? 1e3 : /M/i.test(v) ? 1e6 : 1)) || null;
    out.push({ id: post, url: `https://t.me/${post}`, author: ch, text: decode(text.replace(/<br\s*\/?>/g, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim().slice(0, 1500), at: at ? Math.round(at / 1000) : 0, reach: views });
  }
  return out;
}
// Instagram hashtag search (official). Meta allows 30 different hashtags in 7 days for one account,
// and the app needs "Instagram Public Content Access". Without it Meta answers with an error that we show.
export async function igHashtag(tag, { token = cfg('meta_ig_token'), igId = cfg('meta_ig_user_id') } = {}) {
  const t = String(tag).replace(/^#/, '').replace(/\s+/g, '').toLowerCase();
  if (!t || !token || !igId) return [];
  const g = (path) => http(`${GRAPH}/${path}${path.includes('?') ? '&' : '?'}access_token=${encodeURIComponent(token)}`, { timeoutMs: 20000 });
  const a = await g(`ig_hashtag_search?user_id=${igId}&q=${encodeURIComponent(t)}`);
  if (!a.ok) throw new Error(`Instagram #${t}: ${a.json?.error?.message || a.status || a.err}`);
  const id = a.json?.data?.[0]?.id;
  if (!id) return [];
  const b = await g(`${id}/recent_media?user_id=${igId}&limit=50&fields=id,caption,like_count,comments_count,permalink,timestamp`);
  await logUse('meta', 'hashtag', 2, b.ok ? 1 : 0);
  if (!b.ok) throw new Error(`Instagram #${t}: ${b.json?.error?.message || b.status || b.err}`);
  return (b.json?.data || []).map((m) => ({ id: m.id, url: m.permalink, author: '', text: String(m.caption || '').slice(0, 1500), at: Math.round(Date.parse(m.timestamp) / 1000) || 0, likes: m.like_count ?? null, comments: m.comments_count ?? null }));
}
export async function redditTest(id, secret) {
  if (!id) throw new Error('Add the Reddit app client ID first.');
  const r = await http(viaFeeds('https://www.reddit.com/api/v1/access_token'), {
    method: 'POST', body: 'grant_type=client_credentials', timeoutMs: 15000,
    headers: { Authorization: 'Basic ' + Buffer.from(`${id}:${secret}`).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'aiemp-trends/1.0' },
  });
  if (!r.ok || !r.json?.access_token) throw new Error(r.json?.error || r.json?.message || `HTTP ${r.status || r.err}`);
  return 'OK';
}

// GDELT: worldwide news index, no key, updated every 15 minutes. India sources only. Slow and rate-limited
// (one call per 5 seconds), so callers cache it and keep calls few.
export async function gdelt(query, max = 15) {
  const q = `${/\s/.test(query) ? `"${query}"` : query} sourcecountry:IN`;
  const r = await http(viaFeeds(`https://api.gdeltproject.org/api/v2/doc/doc?query=${encodeURIComponent(q)}&mode=artlist&format=json&maxrecords=${max}&timespan=3d&sort=datedesc`), { headers: { 'User-Agent': UA }, timeoutMs: 30000 });
  await logUse('gdelt', query, 1, r.ok ? 1 : 0);
  if (!r.ok || !Array.isArray(r.json?.articles)) return [];
  const ts = (x) => { const m = String(x || '').match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})/); return m ? Math.round(Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]) / 1000) : 0; };
  return r.json.articles.filter((a) => a.title).map((a) => ({ title: decode(a.title), url: a.url, source: `${a.domain || 'GDELT'} (GDELT)`, published_at: ts(a.seendate), snippet: '' }));
}

// Hacker News front page: what the tech / AI world is reading. No key.
export async function hackerNews(max = 20) {
  const r = await http(viaFeeds(`https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=${max}`), { timeoutMs: 15000 });
  await logUse('hackernews', 'front_page', 1, r.ok ? 1 : 0);
  if (!r.ok || !Array.isArray(r.json?.hits)) return [];
  return r.json.hits.filter((h) => h.title).map((h) => ({
    title: decode(h.title), url: h.url || `https://news.ycombinator.com/item?id=${h.objectID}`, source: 'Hacker News', published_at: h.created_at_i || 0,
    snippet: `${h.points || 0} points, ${h.num_comments || 0} comments`,
  }));
}

// ---- free news APIs with a key (admin adds the key; each is used only when its key is set) ----
export async function gnewsApi(key, q, max = 10) {
  const r = await http(viaFeeds(`https://gnews.io/api/v4/search?q=${encodeURIComponent(q)}&country=in&max=${max}&sortby=publishedAt&apikey=${encodeURIComponent(key)}`), { timeoutMs: 20000 });
  await logUse('gnews', q, 1, r.ok ? 1 : 0);
  if (!r.ok) { if (q === '__test') throw new Error(r.json?.errors?.[0] || `HTTP ${r.status || r.err}`); return []; }
  return (r.json?.articles || []).map((a) => ({ title: decode(a.title), url: a.url, source: a.source?.name || 'GNews', published_at: Math.round(Date.parse(a.publishedAt) / 1000) || 0, snippet: decode(a.description).slice(0, 300) }));
}
export async function currentsApi(key, q, max = 15) {
  const r = await http(viaFeeds(`https://api.currentsapi.services/v1/search?keywords=${encodeURIComponent(q)}&country=IN&language=en&page_size=${max}&apiKey=${encodeURIComponent(key)}`), { timeoutMs: 20000 });
  await logUse('currents', q, 1, r.ok ? 1 : 0);
  if (!r.ok) { if (q === '__test') throw new Error(r.json?.msg || r.json?.message || `HTTP ${r.status || r.err}`); return []; }
  return (r.json?.news || []).map((a) => ({ title: decode(a.title), url: a.url, source: a.author ? `${a.author} (Currents)` : 'Currents', published_at: Math.round(Date.parse(a.published) / 1000) || 0, snippet: decode(a.description).slice(0, 300) }));
}
export async function guardianApi(key, q, max = 10) {
  const from = new Date(Date.now() - 4 * 864e5).toISOString().slice(0, 10);
  const r = await http(viaFeeds(`https://content.guardianapis.com/search?q=${encodeURIComponent(q)}&from-date=${from}&order-by=newest&page-size=${max}&show-fields=trailText&api-key=${encodeURIComponent(key)}`), { timeoutMs: 20000 });
  await logUse('guardian', q, 1, r.ok ? 1 : 0);
  if (!r.ok) { if (q === '__test') throw new Error(r.json?.response?.message || r.json?.message || `HTTP ${r.status || r.err}`); return []; }
  return (r.json?.response?.results || []).map((a) => ({ title: decode(a.webTitle), url: a.webUrl, source: 'The Guardian', published_at: Math.round(Date.parse(a.webPublicationDate) / 1000) || 0, snippet: decode(a.fields?.trailText).slice(0, 300) }));
}

export async function newsData(keyword, max = 10) {
  const key = cfg('newsdata_api_key');
  if (!key) return [];
  const r = await http(`https://newsdata.io/api/1/latest?apikey=${encodeURIComponent(key)}&q=${encodeURIComponent(keyword)}&country=in&language=en,hi`, { timeoutMs: 20000 });
  await logUse('newsdata', 'latest', 1, r.ok ? 1 : 0);
  if (!r.ok) return [];
  return (r.json?.results || []).slice(0, max).map((a) => ({
    title: decode(a.title), url: a.link, source: a.source_name || a.source_id || '', published_at: Math.round(Date.parse(a.pubDate) / 1000) || 0, snippet: decode(a.description).slice(0, 300),
  }));
}
export async function newsDataTest(key) {
  const r = await http(`https://newsdata.io/api/1/latest?apikey=${encodeURIComponent(key)}&country=in&size=1`, { timeoutMs: 20000 });
  if (!r.ok) throw new Error(r.json?.results?.message || r.json?.message || `HTTP ${r.status || r.err}`);
  return 'OK';
}

// ================= MEDIA =================
export async function download(url, maxBytes = 18 * 1024 * 1024) {
  if (!url) return { err: 'no_url' };
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(90000) });
    if (!res.ok) return { err: 'expired', status: res.status };
    const len = Number(res.headers.get('content-length') || 0);
    if (len && len > maxBytes) return { err: 'too_big' };
    const chunks = [];
    let size = 0;
    for await (const c of res.body) {
      size += c.length;
      if (size > maxBytes) return { err: 'too_big' };
      chunks.push(c);
    }
    if (size < 2000) return { err: 'expired' };
    return { buf: Buffer.concat(chunks), type: res.headers.get('content-type') || '' };
  } catch {
    return { err: 'network' };
  }
}

// Thumbnail cache (storage bucket sara-media, <name>.jpg). Returns the image bytes or null.
export async function cachedImage(name, remote) {
  const safe = name.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80);
  const have = await getObject('ono-media', safe + '.jpg').catch(() => null);
  if (have) return have.buf;
  if (!remote) return null;
  const d = await download(remote, 3 * 1024 * 1024);
  if (!d.buf) return null;
  await putObject('ono-media', safe + '.jpg', d.buf, 'image/jpeg').catch((e) => console.error('thumb cache', e.message));
  return d.buf;
}

export const hash = (s) => crypto.createHash('sha1').update(String(s)).digest('hex').slice(0, 20);

// Profiles by username with the cheap actor; if that run fails, once more with the backup actor.
export async function profilesSync(usernames, timeoutSec = 140) {
  try {
    return await apifySync(cfg('apify_profile_actor'), { usernames }, timeoutSec);
  } catch (e) {
    const backup = cfg('apify_profile_actor_backup');
    if (!backup || backup === cfg('apify_profile_actor') || /token is not valid|out of credit/i.test(e.message)) throw e;
    return apifySync(backup, { usernames }, timeoutSec);
  }
}
export async function profilesStart(usernames) {
  try {
    return { ...(await apifyStart(cfg('apify_profile_actor'), { usernames })), actor: cfg('apify_profile_actor') };
  } catch (e) {
    const backup = cfg('apify_profile_actor_backup');
    if (!backup || backup === cfg('apify_profile_actor')) throw e;
    return { ...(await apifyStart(backup, { usernames })), actor: backup };
  }
}
