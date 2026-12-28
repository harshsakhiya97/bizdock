// Measuring only (26 Dec 2026): what one question to Meta's Creator Marketplace costs. Asks the same questions as the live reader,
// one at a time, and keeps Meta's usage headers of every answer in ono.jobs (type oi_measure). Nothing of the creators is changed.
import { all, run, getSetting, setSetting } from './db.js';
import { cfg } from './sara/config.js';
import { metaCreatorDetail, metaCreatorMedia } from './sara/sources.js';
import { audienceFrom, postNumbers } from './onoin.js';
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

// Same creators asked in the old and in the new way, next to what is saved
async function compare(ids, tag) {
  const out = [];
  for (const c of await all('SELECT id, handle, audience, median_views FROM oi_creators WHERE id = ANY(?::bigint[]) ORDER BY id', [ids.slice(0, 5)])) {
    const slim = (d) => ({ err: d.error || null, partners: d.partners.length, a: audienceFrom(d) });
    out.push({ id: Number(c.id), saved: JSON.parse(c.audience || 'null'), old: slim(await metaCreatorDetail(c.handle, 'old')), now: slim(await metaCreatorDetail(c.handle, 'month')) });
  }
  await run("INSERT INTO jobs (type, status, payload, result, finished_at) VALUES ('oi_measure', 'done', ?, ?, datetime('now'))", [JSON.stringify({ type: 'compare', tag }), JSON.stringify(out)]);
}
// How many answers it takes to list the pages of the Business Discovery token (ids only)
async function accounts(tag) {
  let url = `${GRAPH}/me/accounts?${new URLSearchParams({ fields: 'id', limit: '100', access_token: cfg('meta_ig_token') })}`; const log = [];
  for (let i = 0; i < 6 && url; i++) { const r = await fetch(url, { signal: AbortSignal.timeout(30000) }), j = await r.json().catch(() => ({})); log.push({ http: r.status, n: j.data?.length ?? null, next: !!j.paging?.next, err: j.error?.code ?? null, app: head(r, 'x-app-usage'), buc: head(r, 'x-business-use-case-usage') }); url = j.paging?.next || ''; }
  await run("INSERT INTO jobs (type, status, payload, result, finished_at) VALUES ('oi_measure', 'done', ?, ?, datetime('now'))", [JSON.stringify({ type: 'accounts', tag }), JSON.stringify(log)]);
}
// The posts question with all fields and with only the ones that are used
async function fields(ids, tag) {
  const out = [], ig = encodeURIComponent(cfg('meta_cm_ig_id')), key = (d) => (d?.recent_media?.data || d?.recent_media || []).map((m) => [m.permalink, m.creation_time, m.caption, JSON.stringify(m.insights?.data?.map((x) => [x.name, x.total_value?.value ?? x.values?.[0]?.value]).sort()), JSON.stringify(m.tagged_brand ?? null)].join('|'));
  for (const c of await all('SELECT id, handle FROM oi_creators WHERE id = ANY(?::bigint[]) ORDER BY id', [ids.slice(0, 5)])) {
    const get1 = async (f) => (await (await fetch(`${GRAPH}/${ig}/creator_marketplace_creators?${new URLSearchParams({ username: c.handle, fields: f, access_token: cfg('meta_cm_token') })}`, { signal: AbortSignal.timeout(40000) })).json()).data?.[0];
    const a = await get1(ASK.posts), b = await get1('id,biography,profile_picture_url,insights.metrics(total_followers),recent_media.limit(18){creation_time,caption,permalink,insights.metrics(views,likes,comments),tagged_brand}'), ka = key(a), kb = key(b);
    out.push({ id: Number(c.id), posts: [ka.length, kb.length], same: ka.filter((x, i) => x === kb[i]).length, links: (a?.recent_media?.data || a?.recent_media || []).filter((m, i) => m.permalink === (b?.recent_media?.data || b?.recent_media || [])[i]?.permalink).length, bio: a?.biography === b?.biography, pic: !!b?.profile_picture_url, followers: JSON.stringify(a?.insights) === JSON.stringify(b?.insights) });
  }
  await run("INSERT INTO jobs (type, status, payload, result, finished_at) VALUES ('oi_measure', 'done', ?, ?, datetime('now'))", [JSON.stringify({ type: 'fields', tag }), JSON.stringify(out)]);
}

// Free questions to the marketplace (internal only): [{ params }], answers in short: time, size, meters, how many creators and posts
async function free(asks, tag) {
  const out = [], ig = encodeURIComponent(cfg('meta_cm_ig_id'));
  for (const params of (asks || []).slice(0, 40)) {
    const t = Date.now(), r = await fetch(`${GRAPH}/${ig}/creator_marketplace_creators?${new URLSearchParams({ ...params, access_token: cfg('meta_cm_token') })}`, { signal: AbortSignal.timeout(60000) }).catch((e) => ({ status: 0, headers: new Headers(), text: async () => e?.name || 'network' }));
    const text = await r.text(); let j = null; try { j = JSON.parse(text); } catch {}
    const buc = Object.values(head(r, 'x-business-use-case-usage') || {}).flat(), ig1 = buc.find((x) => x.type === 'instagram'), mp = buc.find((x) => x.type === 'creator_marketplace');
    out.push({ ms: Date.now() - t, http: r.status, bytes: text.length, n: j?.data?.length ?? null, posts: (j?.data || []).map((d) => (d.recent_media?.data || d.recent_media || []).length), users: (j?.data || []).slice(0, 12).map((d) => d.username), next: !!j?.paging?.next, cpu: ig1?.total_cputime, time: ig1?.total_time, mp: mp && [mp.call_count, mp.total_cputime], err: j?.error ? `${j.error.code} ${String(j.error.message).slice(0, 220)}` : undefined });
  }
  await run("INSERT INTO jobs (type, status, payload, result, finished_at) VALUES ('oi_measure', 'done', ?, ?, datetime('now'))", [JSON.stringify({ type: 'free', tag }), JSON.stringify(out)]);
}

// Typical views from 18 posts next to the ones from the newest 15 and 12 of the same answer
async function cut(ids, tag) {
  const out = [];
  for (const c of await all('SELECT id, handle, followers FROM oi_creators WHERE id = ANY(?::bigint[])', [ids.slice(0, 25)])) {
    const d = await metaCreatorMedia(c.handle, 18), raw = d.posts.map((p) => ({ u: p.link, t: p.at, v: p.views, l: p.likes, c: p.comments })).sort((a, b) => b.t - a.t);
    out.push([raw.length, ...[18, 15, 12].map((n) => postNumbers(raw.slice(0, n), d.followers || c.followers).median_views)]);
  }
  await run("INSERT INTO jobs (type, status, payload, result, finished_at) VALUES ('oi_measure', 'done', ?, ?, datetime('now'))", [JSON.stringify({ type: 'cut', tag }), JSON.stringify(out)]);
}
// Which Instagram accounts the saved tokens can use, their views (28 days, last day) and whether the marketplace answers for them.
// Only reading; tokens stay in memory and are never saved or shown.
async function reach(tag) {
  const t0 = Date.now(), log = [], seen = new Map(), get = async (path, params) => {
    try { const r = await fetch(`${GRAPH}/${path}?${new URLSearchParams(params)}`, { signal: AbortSignal.timeout(30000) }), j = await r.json().catch(() => ({})); return { r, j, err: j.error ? `${j.error.code}: ${String(j.error.message || '').slice(0, 140)}` : null }; }
    catch (e) { return { r: { status: 0, headers: new Headers() }, j: {}, err: e?.name || 'network' }; }
  };
  for (const k of ['meta_ig_token', 'meta_cm_token']) {
    let after = '';
    for (let page = 0, tries = 0; page < 6 && Date.now() - t0 < 200000;) {
      const x = await get('me/accounts', { fields: 'name,access_token,instagram_business_account{id,username,followers_count}', limit: '50', ...(after ? { after } : {}), access_token: cfg(k) });
      if (x.err) { log.push({ k, err: x.err }); if (/^4:/.test(x.err) && tries++ < 5) { await wait(30000); continue; } break; }
      for (const p of x.j.data || []) { const i = p.instagram_business_account; if (!i) { log.push({ k, page: p.name, ig: 0 }); continue; } if (!seen.has(i.id)) seen.set(i.id, { id: i.id, user: i.username, followers: i.followers_count, page: p.name, by: k, token: p.access_token || cfg(k) }); }
      after = x.j.paging?.next ? x.j.paging?.cursors?.after || '' : ''; page++; if (!after) break;
    }
  }
  const now = Math.floor(Date.now() / 1000), views = async (a, days) => { const x = await get(`${a.id}/insights`, { metric: 'views,reach', period: 'day', metric_type: 'total_value', since: String(now - days * 86400), until: String(now), access_token: a.token }); return x.err ? { err: x.err } : Object.fromEntries((x.j.data || []).map((m) => [m.name, m.total_value?.value ?? null])); };
  const list = [...seen.values()];
  for (const a of list) { if (Date.now() - t0 > 290000) break; a.d28 = await views(a, 28); a.d1 = await views(a, 1); }
  list.sort((a, b) => (b.d28?.views || 0) - (a.d28?.views || 0));
  for (const a of list.slice(0, 12)) {
    if (Date.now() - t0 > 340000) break;
    const x = await get(`${a.id}/creator_marketplace_creators`, { username: 'instagram', fields: 'id,username', access_token: a.token });
    a.market = { http: x.r.status, err: x.err, n: x.j.data?.length ?? null, meter: Object.values(head(x.r, 'x-business-use-case-usage') || {}).flat().map((u) => [u.type, u.call_count, u.total_cputime, u.total_time]) };
  }
  await run("INSERT INTO jobs (type, status, payload, result, finished_at) VALUES ('oi_measure', 'done', ?, ?, datetime('now'))", [JSON.stringify({ type: 'reach', tag }), JSON.stringify({ log, list: list.map(({ token, ...a }) => a) })]);
}
// The normal posts question asked through another of our own accounts (asks.user): does it answer, and how fast does its meter fill. Nothing is changed.
async function tryOn({ user, n = 60 }, tag) {
  const t0 = Date.now(), r0 = await (await fetch(`${GRAPH}/me/accounts?${new URLSearchParams({ fields: 'access_token,instagram_business_account{id,username}', limit: '100', access_token: cfg('meta_ig_token') })}`, { signal: AbortSignal.timeout(30000) })).json();
  const p = (r0.data || []).find((x) => x.instagram_business_account?.username === user), log = [];
  if (p) {
    const list = await all("SELECT handle FROM oi_creators WHERE platform = 'ig' AND status = 'ok' ORDER BY synced_at DESC LIMIT ?", [Math.min(200, n)]);
    let at = 0, stop = false;
    await Promise.all(Array.from({ length: 6 }, async () => {
      while (at < list.length && !stop && Date.now() - t0 < 300000) {
        const c = list[at++], t = Date.now();
        try {
          const r = await fetch(`${GRAPH}/${p.instagram_business_account.id}/creator_marketplace_creators?${new URLSearchParams({ username: c.handle, fields: 'id,biography,profile_picture_url,insights.metrics(total_followers),recent_media.limit(18){creation_time,caption,permalink,insights.metrics(views,likes,comments),tagged_brand}', access_token: p.access_token })}`, { signal: AbortSignal.timeout(40000) }), j = await r.json().catch(() => ({})), d = j.data?.[0];
          const m = Object.values(head(r, 'x-business-use-case-usage') || {}).flat().map((u) => [u.type, u.call_count, u.total_cputime, u.total_time]);
          log.push([Date.now() - t0, Date.now() - t, r.status, d ? (d.recent_media?.data || d.recent_media || []).length : -1, j.error ? `${j.error.code}: ${String(j.error.message || '').slice(0, 90)}` : 0, m]);
          if (m.some((x) => Math.max(x[1], x[2], x[3]) >= 50) || [4, 17, 32, 80002, 190, 200].includes(j.error?.code)) stop = true;
        } catch (e) { log.push([Date.now() - t0, Date.now() - t, 0, -1, e?.name || 'network', []]); }
      }
    }));
  }
  await run("INSERT INTO jobs (type, status, payload, result, finished_at) VALUES ('oi_measure', 'done', ?, ?, datetime('now'))", [JSON.stringify({ type: 'try', user, tag }), JSON.stringify({ found: !!p, err: r0.error?.code ?? null, log })]);
}
// The marketplace reader moves to another of our own accounts (asks.user); the account before it stays saved in *_prev.
// Way back: asks.back = 1. Tokens go from Meta straight into the settings, never into an answer or a log.
async function shift({ user, back }, tag) {
  const from = { id: getSetting('meta_cm_ig_id'), token: getSetting('meta_cm_token') }, out = { from: from.id }; let to = null;
  if (back) to = { id: getSetting('meta_cm_ig_id_prev'), token: getSetting('meta_cm_token_prev') };
  else for (let i = 0; i < 9 && !to; i++) {
    const j = await (await fetch(`${GRAPH}/me/accounts?${new URLSearchParams({ fields: 'access_token,instagram_business_account{id,username}', limit: '100', access_token: cfg('meta_ig_token') })}`, { signal: AbortSignal.timeout(30000) })).json().catch(() => ({}));
    const p = (j.data || []).find((x) => x.instagram_business_account?.username === user);
    if (p?.access_token) to = { id: p.instagram_business_account.id, token: p.access_token }; else { out.err = j.error?.code ?? 'not found'; if (out.err !== 4) break; await wait(30000); }
  }
  if (to?.id && to?.token && to.id !== from.id) {
    const d = await (await fetch(`${GRAPH}/debug_token?${new URLSearchParams({ input_token: to.token, access_token: to.token })}`, { signal: AbortSignal.timeout(30000) })).json().catch(() => ({}));
    out.token = { valid: d.data?.is_valid ?? null, type: d.data?.type ?? null, expires: d.data?.expires_at ?? null, data: d.data?.data_access_expires_at ?? null, scopes: d.data?.scopes ?? null };
    if (d.data?.is_valid !== false) {
      await setSetting('meta_cm_token_prev', from.token); await setSetting('meta_cm_ig_id_prev', from.id);
      await setSetting('meta_cm_token', to.token); await setSetting('meta_cm_ig_id', to.id); await setSetting('oi_meta_use', '');
      out.to = to.id; delete out.err;
    }
  }
  await run("INSERT INTO jobs (type, status, payload, result, finished_at) VALUES ('oi_measure', 'done', ?, ?, datetime('now'))", [JSON.stringify({ type: 'shift', user, tag }), JSON.stringify(out)]);
}
export async function measure({ type, ids = [], tag = '', gap = 300, asks }) {
  if (type === 'cut') return cut(ids, tag);
  if (type === 'free') return free(asks, tag);
  if (type === 'compare') return compare(ids, tag);
  if (type === 'accounts') return accounts(tag);
  if (type === 'reach') return reach(tag);
  if (type === 'shift') return shift(asks || {}, tag);
  if (type === 'try') return tryOn(asks || {}, tag);
  if (type === 'fields') return fields(ids, tag);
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
