// Influencers.club (paid creator database, api-dashboard.influencers.club). The key is saved in Admin > Sara > Keys and never sent to a browser.
// What we use, and what each costs in their credits (their docs, Dec 2026):
//  - Account credits: free. Dictionaries (locations, niches, languages): free.
//  - Discovery: India Instagram creators by niche and followers, up to 200 a page, 0.01 credit for each creator returned. They are added like a list import.
//  - Enrich one creator: profile 0.2 (email, location, links), analytics 0.8 (audience, engagement, growth), full 1.
//  - Similar creators: 0.01 for each creator returned.
// A trial account gets about 30 successful calls; API work after that needs their paid plan.
// The reply shapes are read with care (several field names are tried), and the raw reply of the last call is kept so the admin can see it.
import { logSpend } from './oi-cost.js';
import { all, get, run, getSetting, setSetting } from './db.js';
import { cfg } from './sara/config.js';
import { audit } from './onoin-records.js';
import { env } from './runtime.js';

const BASE = env('ICLUB_BASE_URL') || 'https://api-dashboard.influencers.club';
const now = () => Math.floor(Date.now() / 1000);
const clip = (v, n) => String(v ?? '').trim().slice(0, n);
const J = (s, d) => { try { return s == null ? d : JSON.parse(s); } catch { return d; } };
export const iclubReady = () => !!cfg('iclub_api_key');

export async function iclubTables() {
  // one row for each creator and kind of read (profile, analytics, full): the whole reply, for later use
  await run('CREATE TABLE IF NOT EXISTS oi_iclub (handle text not null, mode text not null, data text not null, credits double precision, at bigint not null, primary key (handle, mode))');
  await run('ALTER TABLE oi_iclub ENABLE ROW LEVEL SECURITY');
  await run("DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN REVOKE ALL ON oi_iclub FROM anon, authenticated; END IF; END $$");
}

async function call(method, path, body, key = cfg('iclub_api_key')) {
  if (!key) { const e = new Error('The Influencers.club API key is not saved. Add it in Admin > Sara > Keys.'); e.status = 400; throw e; }
  const r = await fetch(BASE + path, { method, headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Accept: 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(90000) });
  const t = await r.text(), j = J(t, null);
  if (!r.ok) {
    const why = [j?.error || j?.detail || j?.message, j?.field_errors || j?.errors].filter(Boolean).map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ') || t;
    const e = new Error(`Influencers.club said ${r.status}: ${clip(why, 700)}`); e.status = r.status; e.body = clip(t, 2000); throw e;
  }
  return j;
}
// their docs show both /public/v2 and the older /public/v1 paths: try the new one, then the old
async function call2(method, p, body, key) {
  try { return await call(method, `/public/v2${p}`, body, key); } catch (e) { if (e.status === 404 || e.status === 405) return call(method, `/public/v1${p}`, body, key); throw e; }
}
const keep = (what, x) => { logSpend('iclub', what, x?.meta?.credits_cost ?? x?.credits_cost); return setSetting('iclub_last', JSON.stringify({ what, at: now(), reply: clip(JSON.stringify(x), 6000) })); };

// the first list found in a reply, one or two levels down
const firstList = (r) => { if (Array.isArray(r)) return r; for (const v of Object.values(r || {})) { if (Array.isArray(v)) return v; if (v && typeof v === 'object') for (const w of Object.values(v)) if (Array.isArray(w)) return w; } return []; };
const numIn = (o, ...ks) => { for (const k of ks) { const v = k.split('.').reduce((a, x) => (a == null ? a : a[x]), o); if (v != null && v !== '' && !Number.isNaN(Number(v))) return Number(v); } return null; };
export async function iclubCredits(key) {
  const r = await call2('GET', '/accounts/credits/', null, key);
  await setSetting('iclub_credits_raw', clip(JSON.stringify(r), 1500));
  return { available: numIn(r, 'credits_available', 'available', 'credits', 'data.credits_available', 'result.credits_available', 'remaining', 'credits_left'), used: numIn(r, 'credits_used', 'used', 'data.credits_used', 'result.credits_used') };
}
// Used by the Test button in Admin > Sara
export const iclubTest = async (key) => { const c = await iclubCredits(key); return `${c.available} credits left, ${c.used} used`; };

// pull the creator list out of whatever shape the reply has
const listOf = (r) => { const l = r?.accounts || r?.creators || r?.results || r?.data?.accounts || r?.data?.creators || r?.data; return Array.isArray(l) ? l : firstList(r); };
const pick = (o, ...ks) => { for (const k of ks) { const v = k.split('.').reduce((a, x) => (a == null ? a : a[x]), o); if (v != null && v !== '') return v; } return null; };
function creatorOf(x) {
  const p = x?.profile || x?.instagram || x || {};
  const handle = pick(p, 'handle', 'username', 'user_name') || pick(x, 'handle', 'username');
  return {
    username: String(handle || '').replace(/^@/, '').toLowerCase(),
    name: pick(p, 'full_name', 'name', 'fullname') || '',
    followers: Number(pick(p, 'followers', 'follower_count', 'followers_count', 'number_of_followers') ?? pick(x, 'followers', 'follower_count') ?? 0) || 0,
    pic: pick(p, 'picture', 'profile_picture', 'profile_pic_url', 'avatar') || '',
    engagement: Number(pick(p, 'engagement_percent', 'engagement_rate', 'engagement') ?? 0) || null,
  };
}

// Discovery: one page of India Instagram creators. Returns the creators, whether there are more, and what it cost.
async function discoverPage({ niche, min, max, location, page, limit }) {
  const filters = { location: [location || 'India'], followers_count: { min: min || 10000, ...(max ? { max } : {}) } };
  if (niche) filters.niche = [niche];
  let r;
  try { r = await call2('POST', '/discovery/', { platform: 'instagram', filters, paging: { limit, offset: page * limit } }); }
  catch (e) {
    if (e.status !== 400) throw e;
    try { r = await call2('POST', '/discovery/', { platform: 'instagram', filters, paging: { limit, page } }); } // older form
    catch (e2) { e2.message = `${e.message} | older form: ${e2.message}`; throw e2; }
  }
  await keep('discovery', r);
  const list = listOf(r).map(creatorOf).filter((c) => c.username);
  const meta = r?.meta?.page || r?.result?.meta?.page || r?.meta || {};
  return { list, more: meta.has_more ?? list.length >= limit, total: meta.total ?? r?.total ?? null, credits: Number(r?.meta?.credits_cost ?? r?.credits_cost ?? 0) || null };
}

function audienceOf(d) {
  // turn their audience lists into [[name, share]] lists for audienceFrom()
  const a = d?.audience || d?.audience_followers || d?.analytics?.audience || d?.result?.audience || null;
  if (!a) return null;
  const arr = (v) => (Array.isArray(v) ? v.map((x) => [x.code || x.name || x.key || x.city || x.range || x.gender, Number(x.weight ?? x.share ?? x.percent ?? x.value ?? 0)]).filter((x) => x[0]) : v && typeof v === 'object' ? Object.entries(v).map(([k, w]) => [k, Number(w) || 0]) : []);
  return { gender: arr(a.genders || a.gender), age: arr(a.ages || a.age || a.age_groups), cities: arr(a.cities || a.geo_cities || a.top_cities) };
}

export function registerIclub(app, { teams, pub, HttpError, importCreators, audienceFrom, topAge }) {
  const fail = (e) => { throw new HttpError(e.status === 401 || e.status === 403 ? 400 : e.status === 402 ? 402 : 502, e.message); };
  for (const [base, mw] of teams) {
    // status: is the key saved, how many credits are left, and the last reply (for the admin to check)
    app.get(`${base}/iclub`, ...mw, pub(async (_req, res) => {
      if (!iclubReady()) return res.json({ ready: false });
      let credits = null, error = '';
      try { credits = await iclubCredits(); } catch (e) { error = e.message; }
      const n = await get('SELECT COUNT(*) AS n FROM oi_iclub');
      res.json({ ready: true, credits, error, creditsReply: J(getSetting('iclub_credits_raw'), null), enriched: Number(n?.n || 0), added: Number(getSetting('iclub_added') || 0), last: J(getSetting('iclub_last'), null) });
    }));
    // the allowed filter values (free): creator-locations, niches, sub-niches, languages
    app.get(`${base}/iclub/dict/:kind`, ...mw, pub(async (req, res) => {
      const kind = ['creator-locations', 'niches', 'sub-niches', 'languages'].includes(req.params.kind) ? req.params.kind : null;
      if (!kind) throw new HttpError(400, 'Unknown list.');
      try {
        const r = await call2('GET', `/discovery/classifier/${kind}/?platform=instagram&limit=100${req.query.q ? `&search=${encodeURIComponent(clip(req.query.q, 40))}` : ''}`);
        await keep(`list ${kind}`, r);
        res.json({ items: firstList(r).slice(0, 300) });
      } catch (e) { fail(e); }
    }));
    // find India creators and add them; pages of up to 200, at most 10 pages in one go
    app.post(`${base}/iclub/discover`, ...mw, pub(async (req, res) => {
      const b = req.body || {}, pages = Math.min(10, Math.max(1, Number(b.pages) || 1)), limit = Math.min(200, Math.max(10, Number(b.limit) || 200)), start = Math.max(0, Number(b.page) || 0);
      const who = req.user?.name || req.user?.email || 'Admin', category = clip(b.category, 40);
      let found = 0, added = 0, known = 0, more = true, total = null, page = start, cost = 0;
      try {
        for (; page < start + pages && more; page++) {
          const r = await discoverPage({ niche: clip(b.niche, 80) || null, min: Number(b.min) || 10000, max: Number(b.max) || null, location: clip(b.location, 60) || 'India', page, limit });
          found += r.list.length; more = r.more && r.list.length > 0; total = r.total ?? total; cost += r.credits || r.list.length * 0.01;
          const x = await importCreators(r.list.map((c) => ({ username: c.username, followers: c.followers, name: c.name, pic: c.pic, category })), 'iclub', who);
          added += x.added; known += x.known;
        }
      } catch (e) { if (!found) fail(e); }
      await setSetting('iclub_added', String(Number(getSetting('iclub_added') || 0) + added));
      res.json({ found, added, known, nextPage: more ? page : null, total, credits: Math.round(cost * 100) / 100 });
    }));
    // read one creator in depth: profile (0.2), analytics (0.8) or full (1 credit). Audience goes onto the creator's card.
    app.post(`${base}/iclub/enrich`, ...mw, pub(async (req, res) => {
      const handle = clip(req.body?.handle, 40).replace(/^@/, '').toLowerCase(), mode = ['profile', 'analytics', 'full'].includes(req.body?.mode) ? req.body.mode : 'analytics';
      if (!/^[a-z0-9._]{2,30}$/.test(handle)) throw new HttpError(400, 'Give an Instagram username.');
      let r;
      try { r = await call2('POST', `/creators/enrich/handle/${mode}/`, { platform: 'instagram', handle }); } catch (e) { fail(e); }
      await keep(`enrich ${mode}`, r);
      const d = r?.result || r?.data || r;
      await run('INSERT INTO oi_iclub (handle, mode, data, credits, at) VALUES (?,?,?,?,?) ON CONFLICT (handle, mode) DO UPDATE SET data=excluded.data, credits=excluded.credits, at=excluded.at', [handle, mode, JSON.stringify(d), Number(r?.meta?.credits_cost ?? r?.credits_cost ?? 0) || null, now()]);
      const c = await get("SELECT id FROM oi_creators WHERE platform='ig' AND handle=?", [handle]);
      const a = audienceFrom ? audienceFrom(audienceOf(d) || {}) : null;
      if (c && a) await run('UPDATE oi_creators SET top_age=COALESCE(?, top_age), audience=?, women=COALESCE(?, women), aud_cities=COALESCE(?, aud_cities), audience_at=? WHERE id=?',
        [topAge(a), JSON.stringify(a), a.women ?? null, a.cities ? `|${a.cities.map((x) => x[0].toLowerCase()).join('|')}|` : null, now(), c.id]);
      await audit('creators', c?.id || null, req.user?.name || req.user?.email || 'Admin', `Read @${handle} from Influencers.club (${mode})`);
      const ig = d?.instagram || d?.profile || {};
      res.json({ handle, mode, credits: r?.meta?.credits_cost ?? r?.credits_cost ?? null, onCard: !!(c && a), inList: !!c, audience: a,
        summary: { name: pick(ig, 'full_name', 'name') || pick(d, 'first_name'), followers: pick(ig, 'follower_count', 'followers'), engagement: pick(ig, 'engagement_percent', 'engagement_rate') ?? pick(d, 'engagement_percent'), location: pick(d, 'location'), email: pick(d, 'email') ? 'found' : 'none', category: pick(d, 'niche', 'category') } });
    }));
    // what was read for one creator
    app.get(`${base}/iclub/creator/:handle`, ...mw, pub(async (req, res) => {
      const rows = await all('SELECT mode, data, credits, at FROM oi_iclub WHERE handle=? ORDER BY at DESC', [clip(req.params.handle, 40).toLowerCase()]);
      res.json({ reads: rows.map((x) => ({ mode: x.mode, at: Number(x.at), credits: x.credits, data: J(x.data, null) })) });
    }));
  }
}
