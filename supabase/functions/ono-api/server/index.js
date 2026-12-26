// OnO Creators: the server of the public creator site (/ono-in) and of its pages in the CRM.
//   /ono-api/oi/*        public site (no login)
//   /ono-api/oi-panel/*  CRM pages (the CRM's login, see team.js)
//   /ono-api/oi-social/* the site's Listening page, opened with a PIN (social.js)
//   /ono-api/internal/*  background work (own key, see secrets.js)
import express from 'express';
import crypto from 'node:crypto';
import { Buffer } from 'node:buffer';
import { all, get, run, loadSettings, getSetting, setSetting, transaction } from './db.js';
import { IS_EDGE, INTERNAL_KEY, waitUntil, env } from './runtime.js';
import { onoScope, runAsOno } from './keyscope.js';
import { pump, recoverStuck, runClaimed, cleanupJobs } from './jobs.js';
import { registerOnoIn, oiTick, bulkCreators } from './onoin.js';
import { putObject } from './storage.js';
import { measure } from './measure.js';

const app = express();
class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

app.use((req, _res, next) => { req.url = req.url.replace(/^\/functions\/v1/, '').replace(/^\/ono-api(?=\/|\?|$)/, '/api'); next(); });
app.use((req, res, next) => {
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Headers', 'authorization, content-type, x-client-info, apikey, x-region');
  res.set('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.set('Access-Control-Max-Age', '86400');
  if (req.method === 'OPTIONS') return res.status(204).end();
  next();
});
app.use('/api/internal/import/photo', express.raw({ type: '*/*', limit: '10mb' }));
app.use(express.json({ limit: '30mb' }));
app.use(wrap(async (_req, _res, next) => { await loadSettings(); next(); }));

// Flood guard: each login (or address) may make 300 requests a minute
let hits = new Map(), hitsMinute = 0;
app.use('/api', (req, res, next) => {
  if (req.path.startsWith('/internal/')) return next();
  const minute = Math.floor(Date.now() / 60000);
  if (minute !== hitsMinute) { hits = new Map(); hitsMinute = minute; }
  const who = (req.headers.authorization || '').slice(-24) || req.headers['x-forwarded-for'] || req.ip, n = (hits.get(who) || 0) + 1;
  hits.set(who, n);
  if (n > 300) return res.status(429).json({ error: 'Too many requests. Please wait a minute.' });
  next();
});

const closed = (_req, _res, next) => next(new HttpError(404, 'Not found.')); // the old platform's admin and company logins
app.use(['/api/oi', '/api/oi-panel', '/api/oi-social'], onoScope);
registerOnoIn(app, { admin: closed, owner: closed, wrap, HttpError });
app.get('/api/health', wrap(async (_req, res) => res.json({ ok: !!(await get('SELECT 1 AS x')) })));

/* ---------- background work: the database calls /tick every minute once it is switched on (private.ono_tick) ---------- */
const same = (a, b) => { const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || '')); return y.length > 0 && x.length === y.length && crypto.timingSafeEqual(x, y); };
const internal = (req, _res, next) => (same(req.headers['x-internal-key'], INTERNAL_KEY()) ? next() : next(new HttpError(403, 'Forbidden.')));
const everySec = async (key, sec) => {
  const t = Math.floor(Date.now() / 1000);
  if (t - Number(getSetting(key) || 0) < sec) return false;
  await setSetting(key, String(t));
  return true;
};
async function tick() {
  const step = async (name, fn) => { try { await fn(); } catch (e) { console.error('tick', name, e); } };
  await loadSettings(true);
  await step('recover', recoverStuck);
  await step('pump', pump);
  if (await everySec('tick_oi_at', 280)) await step('onoin', () => runAsOno(() => oiTick()));
  if (await everySec('tick_cleanup_at', 6 * 3600)) await step('cleanup', cleanupJobs);
  await step('pump2', pump);
}
app.post('/api/internal/tick', internal, wrap(async (_req, res) => { waitUntil(tick()); res.status(202).json({ ok: true }); }));
app.post('/api/internal/measure', internal, wrap(async (req, res) => { waitUntil(runAsOno(() => measure(req.body || {}))); res.status(202).json({ ok: true }); })); // measure.js
app.post('/api/internal/job/:id', internal, wrap(async (req, res) => {
  const ok = await runClaimed(Number(req.params.id), String(req.body?.token || ''));
  res.status(ok ? 202 : 409).json({ ok });
}));

/* ---------- the one-time move of the old data: a key that is made for it and ends by itself ---------- */
const TABLES = ['oi_ai_briefs', 'oi_audit', 'oi_claims', 'oi_creators', 'oi_finds', 'oi_iclub', 'oi_leads', 'oi_private', 'oi_snaps', 'oi_spend', 'ol_alerts', 'ol_briefs', 'ol_campaigns', 'ol_items', 'ol_media', 'ol_points', 'ol_reports', 'ol_watch', 'sara_ai_usage', 'sara_api_usage', 'settings'];
const importing = wrap(async (req, _res, next) => {
  const given = crypto.createHash('sha256').update(String(req.headers['x-import-key'] || req.body?.key || '')).digest('hex');
  const [hash, until] = String((await get("SELECT value FROM settings WHERE key='import_key'"))?.value || '').split(':');
  if (!hash || !same(given, hash) || !(Number(until) > Date.now() / 1000)) throw new HttpError(403, 'Forbidden.');
  next();
});
app.post('/api/internal/import/rows', importing, wrap(async (req, res) => {
  const { table, rows } = req.body || {};
  if (!TABLES.includes(table) || !Array.isArray(rows)) throw new HttpError(400, 'Unknown table.');
  const keep = table === 'settings' ? rows.filter((r) => r.key !== 'import_key') : rows;
  const n = await run(`WITH x AS (INSERT INTO ${table} SELECT * FROM json_populate_recordset(null::${table}, ?::text::json) ON CONFLICT DO NOTHING RETURNING 1) SELECT * FROM x`, [JSON.stringify(keep)]);
  res.json({ added: n });
}));
app.post('/api/internal/import/creators', importing, wrap(async (req, res) => {
  if (!Array.isArray(req.body?.rows) || req.body.rows.length > 1500) throw new HttpError(400, 'Bad list.');
  res.json(await runAsOno(() => bulkCreators(req.body.rows)));
}));
app.post('/api/internal/import/photo', importing, wrap(async (req, res) => {
  const name = String(req.query.name || '');
  if (!/^[\w.-]{1,120}\.jpg$/.test(name) || !Buffer.isBuffer(req.body)) throw new HttpError(400, 'Bad photo.');
  await putObject('ono-media', name, req.body, 'image/jpeg');
  res.json({ ok: true });
}));
app.post('/api/internal/import/done', importing, wrap(async (_req, res) => {
  const counts = {};
  await transaction(async () => {
    for (const t of TABLES) {
      counts[t] = (await get(`SELECT COUNT(*) AS n FROM ${t}`)).n;
      if (await get("SELECT 1 AS x FROM information_schema.columns WHERE table_schema='ono' AND table_name=? AND column_name='id'", [t])) await get(`SELECT setval(pg_get_serial_sequence('ono.${t}','id'), GREATEST((SELECT COALESCE(MAX(id),0) FROM ${t}), 1)) AS x`);
    }
  });
  res.json({ counts });
}));

app.use((_req, _res, next) => next(new HttpError(404, 'Not found.')));
app.use((err, _req, res, _next) => {
  const status = err.status || 500;
  if (status === 500) console.error(err);
  res.status(status).json({ error: status === 500 ? 'Something went wrong on the server.' : err.message });
});
app.listen(Number(env('PORT')) || (IS_EDGE ? 8000 : 4517));
