// Measuring only (26 Dec 2026): what one question to Meta's Creator Marketplace costs. Asks the same questions as the live reader,
// one at a time, and keeps Meta's usage headers of every answer in ono.jobs (type oi_measure). Nothing of the creators is changed.
import { all, run } from './db.js';
import { cfg } from './sara/config.js';
import { env } from './runtime.js';

const GRAPH = env('SARA_GRAPH_BASE') || 'https://graph.facebook.com/v23.0';
// Meta refuses the first form (code 100: last_14_days not allowed with a breakdown), the live reader then asks the short form
const by = (b) => `id,insights.metrics(creator_engaged_accounts).period(overall).time_range(last_14_days).breakdown(${b})`;
const ASK = {
  posts: 'id,username,biography,profile_picture_url,insights.metrics(total_followers),recent_media.limit(18){id,creation_time,caption,permalink,media_type,insights.metrics(views,likes,comments),tagged_brand}',
  brands: 'id,username,biography,past_brand_partnership_partners', gender: by('gender'), age: by('age'), city: by('top_cities'),
  ...Object.fromEntries([['gender2', 'gender'], ['age2', 'age'], ['city2', 'top_cities']].map(([k, b]) => [k, `id,insights.metrics(creator_engaged_accounts).breakdown(${b})`])),
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const head = (r, k) => { try { return JSON.parse(r.headers.get(k) || 'null'); } catch { return null; } };

async function ask(path, params) {
  const t = Date.now();
  try {
    const r = await fetch(`${GRAPH}/${path}?${new URLSearchParams({ ...params, access_token: cfg('meta_cm_token') })}`, { signal: AbortSignal.timeout(40000) });
    const text = await r.text(); let j = null; try { j = JSON.parse(text); } catch {}
    const e = j?.error, row = j?.data?.[0];
    return { ms: Date.now() - t, at: new Date().toISOString().slice(11, 19), http: r.status, bytes: text.length, app: head(r, 'x-app-usage'), buc: head(r, 'x-business-use-case-usage'),
      ...(row ? { got: 1, posts: (row.recent_media?.data || row.recent_media || []).length || 0, ins: row.insights ? 1 : 0 } : {}), ...(e ? { err: { code: e.code, sub: e.error_subcode ?? null, type: e.type, msg: String(e.message || '').slice(0, 200) } } : {}) };
  } catch (e) { return { ms: Date.now() - t, http: 0, err: { msg: e?.name || 'network' } }; } // never the address: the token is in it
}
const top = (list) => Math.max(0, ...list.filter(Boolean).map((u) => Math.max(Number(u.total_cputime) || 0, Number(u.total_time) || 0, Number(u.call_count) || 0)));
const full = (x) => top(Object.values(x.buc || {}).flat()) >= 88 || top([x.app]) >= 95; // well before Meta's own 100

export async function measure({ type, ids = [], tag = '', gap = 300 }) {
  const ig = encodeURIComponent(cfg('meta_cm_ig_id')), probe = () => ask(ig, { fields: 'id' }), log = [], t0 = Date.now();
  if (type !== 'probe' && !ASK[type]) throw new Error('Unknown question.');
  const before = await probe();
  let stop = '';
  if (type !== 'probe') for (const c of await all(`SELECT id, handle FROM oi_creators WHERE id = ANY(?::bigint[]) ORDER BY id`, [ids.slice(0, 25)])) {
    const x = await ask(`${ig}/creator_marketplace_creators`, { username: c.handle, fields: ASK[type] });
    log.push({ id: Number(c.id), ...x });
    if (full(x) || [4, 17, 32, 613, 80002, 190].includes(x.err?.code)) { stop = 'limit'; break; }
    if (Date.now() - t0 > 300000) { stop = 'time'; break; }
    await wait(gap);
  }
  await wait(5000);
  const after = await probe();
  await run("INSERT INTO jobs (type, status, payload, result, finished_at) VALUES ('oi_measure', 'done', ?, ?, datetime('now'))", [JSON.stringify({ type, tag }), JSON.stringify({ type, tag, stop, before, after, log })]);
}
