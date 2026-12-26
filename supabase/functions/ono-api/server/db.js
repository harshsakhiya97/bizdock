// Postgres database (Supabase). Same helpers as the old SQLite version (all / get / run / transaction),
// but every call returns a Promise: always `await` them.
// SQL is still written SQLite-style: `?` placeholders, datetime('now','-1 day'), date('now','start of month'),
// INSERT OR IGNORE, GROUP_CONCAT. The helpers below translate it for Postgres.
import postgres from 'postgres';
import { AsyncLocalStorage } from 'node:async_hooks';

const env = (k) => (typeof Deno !== 'undefined' ? Deno.env.get(k) : process.env[k]);
// BizDock: a database login of its own (ono_api) that can only see the schema `ono`. Its password is read by secrets.js.
import { dbUrl } from './secrets.js';
const URL = await dbUrl();
export const DB_DRIVER = 'postgres';
export const IS_EDGE = typeof Deno !== 'undefined' && !!env('SUPABASE_URL');

const NUM = { to: 0, from: [20, 1700], serialize: (x) => String(x), parse: (x) => Number(x) };
const connect = (more = {}) => postgres(URL, {
  max: Number(env('DB_POOL_MAX')) || 2, // the database is shared with the CRM: keep few connections
  idle_timeout: 10,
  connect_timeout: 15,
  prepare: false, // required by the Supabase connection pooler (transaction mode)
  max_pipeline: 1, // one question at a time on a connection: the pooler can lose answers when several are sent together
  onnotice: () => {},
  types: { num: NUM },
  ...more,
});
export let sql = connect();
// Transactions have a connection of their own: postgres.js can fail to start one on a pool with max_pipeline 1
// ("UNSAFE_TRANSACTION"). Inside a transaction the queries wait for each other anyway.
let txSql = null;

const txStore = new AsyncLocalStorage(); // the open transaction, if any
// Sometimes a connection from an edge function to the pooler goes silent: no answer and no error, for ever. Every later request in
// that server copy then hung too (seen 21 Dec 2026: 3 to 9 of 12 calls at the same time never came back; calls without the
// database always did). So: a read that gets no answer in time is asked again on fresh connections, and nothing waits for ever.
const GUARD = IS_EDGE || env('DB_GUARD') === '1';
const READ_MS = Number(env('DB_READ_MS')) || 8000, LAST_MS = Number(env('DB_LAST_MS')) || 60000;
const LATE = Symbol('late');
function within(promise, ms) {
  if (!GUARD) return promise;
  let timer;
  promise.catch(() => {}); // if it fails after we stopped waiting, nobody else would catch it
  return Promise.race([promise, new Promise((ok) => { timer = setTimeout(() => ok(LATE), ms); })]).finally(() => clearTimeout(timer));
}
function freshConnections(old) {
  if (sql !== old) return; // another query already did it
  console.error('database: no answer, opening fresh connections');
  sql = connect();
  old.end({ timeout: 60 }).catch(() => {}); // lets queries that still work finish
}
const noAnswer = () => Object.assign(new Error('The database did not answer in time. Please try again.'), { code: 'DB_TIMEOUT' });
async function ask(text, params) {
  const tx = txStore.getStore();
  if (!tx && /^\s*(SELECT|WITH)\b/i.test(text) && !/\b(INSERT|UPDATE|DELETE)\b/i.test(text)) {
    const pool = sql, q = pool.unsafe(text, params), first = await within(q, READ_MS);
    if (first !== LATE) return first;
    // stop the first one before asking again: a slow count must not run twice at the same time on the shared database
    try { Promise.resolve(q.cancel()).catch(() => {}); } catch {}
    freshConnections(pool);
  }
  // writes are never sent twice: we cannot know whether the first one arrived
  const rows = await within((tx || sql).unsafe(text, params), LAST_MS);
  if (rows === LATE) { if (!tx) freshConnections(sql); throw noAnswer(); }
  return rows;
}

// Tables that have an `id` column: INSERTs into them return the new id (like SQLite lastInsertRowid).
const ID_TABLES = new Set([
  'companies', 'users', 'kb_messages', 'employees', 'leads', 'activity', 'vacancies', 'candidates', 'voice_calls',
  'wallet_txns', 'jobs', 'sara_ai_usage', 'sara_api_usage', 'sara_news', 'sara_tracked', 'sara_scans', 'sara_topics',
  'sara_scripts', 'sara_reports', 'sara_alerts', 'sara_plans', 'sara_suggestions', 'voice_contacts', 'wa_contacts', 'wa_messages', 'sara_niche_dir', 'ank_scheduled',
  'devesh_designs', 'doc_items', 'documents', 'arjun_reports', 'maya_staff', 'maya_tasks', 'maya_reports', 'sara_pattern_reports',
  'yt_drive_accounts', 'yt_channels', 'yt_drive_videos', 'yt_upload_jobs', 'ank_accounts', 'ank_mails', 'ank_summaries', 'komal_profiles', 'yt_comments', 'cal_offers', 'cal_holds', 'cal_bookings', 'wac_messages',
  'isha_runs', 'isha_guests', 'em_lists', 'em_contacts', 'em_emails', 'em_sequences', 'em_sends', 'em_recipients', 'tr_accounts', 'tr_snaps', 'tr_posts', 'tr_fb_pages', 'tr_yt_channels', 'tr_links', 'oi_creators', 'oi_leads', 'oi_claims', 'oi_users', 'ol_watch', 'ol_items', 'ol_alerts', 'ol_reports', 'ol_checks', 'ol_media', 'ol_campaigns',
]);

const cache = new Map();
function translate(q) {
  let t = cache.get(q);
  if (t) return t;
  let out = '';
  let n = 0;
  for (let i = 0; i < q.length; i++) {
    const ch = q[i];
    if (ch === "'") {
      // copy a quoted string as it is
      let j = i + 1;
      while (j < q.length) {
        if (q[j] === "'" && q[j + 1] === "'") j += 2;
        else if (q[j] === "'") break;
        else j++;
      }
      out += q.slice(i, j + 1);
      i = j;
    } else if (ch === '?') out += '$' + ++n;
    else out += ch;
  }
  out = out
    .replace(/\bdatetime\(/gi, 'sqlite_datetime(')
    .replace(/(^|[^\w.])date\(/gi, '$1sqlite_date(')
    .replace(/\bGROUP_CONCAT\(/gi, 'group_concat(');
  const ignore = /^\s*INSERT\s+OR\s+IGNORE\s+INTO/i.test(out);
  if (ignore) out = out.replace(/^\s*INSERT\s+OR\s+IGNORE\s+INTO/i, 'INSERT INTO');
  if (/^\s*INSERT\s+OR\s+REPLACE/i.test(out)) throw new Error('INSERT OR REPLACE is not supported: use ON CONFLICT ... DO UPDATE');
  const ins = out.match(/^\s*INSERT\s+INTO\s+([a-z_]+)/i);
  const returning = /\bRETURNING\b/i.test(out);
  if (ignore) out = out.replace(/;?\s*$/, '') + ' ON CONFLICT DO NOTHING';
  if (ins && !returning && ID_TABLES.has(ins[1].toLowerCase())) out = out.replace(/;?\s*$/, '') + ' RETURNING id';
  t = { text: out, insert: !!ins };
  if (cache.size > 2000) cache.clear();
  cache.set(q, t);
  return t;
}

const clean = (params) =>
  (Array.isArray(params) ? params : [params]).map((v) => {
    if (v === undefined || (typeof v === 'number' && !Number.isFinite(v))) return null;
    if (v === true) return 1;
    if (v === false) return 0;
    if (typeof v === 'number' && !Number.isInteger(v)) return sql.typed(v, 701); // float: lets Postgres round into integer columns
    if (typeof v === 'bigint') return Number(v);
    return v;
  });


async function exec(q, params) {
  const t = translate(q);
  try {
    return { t, rows: await ask(t.text, clean(params)) };
  } catch (e) {
    e.message = `${e.message}\n  SQL: ${t.text.slice(0, 300)}`;
    throw e;
  }
}

export async function all(q, params = []) {
  const { rows } = await exec(q, params);
  return rows.map((r) => ({ ...r }));
}

export async function get(q, params = []) {
  return (await all(q, params))[0] || null;
}

// INSERT returns the new id (or null). Other statements return the number of changed rows.
export async function run(q, params = []) {
  const { t, rows } = await exec(q, params);
  if (t.insert) return rows[0]?.id ?? null;
  return rows.count ?? 0;
}

// Run several writes as one: all or nothing. Inside fn, all / get / run use the same transaction.
export async function transaction(fn) {
  if (txStore.getStore()) return fn(run);
  const pool = (txSql ||= connect({ max: 1, max_pipeline: 100 })), done = await within(pool.begin((tx) => txStore.run(tx, () => fn(run))), LAST_MS * 2);
  if (done === LATE) { if (txSql === pool) txSql = null; pool.end({ timeout: 60 }).catch(() => {}); throw noAnswer(); }
  return done;
}

// ---------- settings (kept in memory, refreshed every few seconds) ----------
let settings = new Map();
let settingsAt = 0;
let settingsLoading = null;
export async function loadSettings(force = false) {
  if (!force && Date.now() - settingsAt < 5000) return;
  if (!settingsLoading) {
    settingsLoading = ask('SELECT key, value FROM settings', [])
      .then((rows) => { settings = new Map(rows.map((r) => [r.key, r.value])); settingsAt = Date.now(); })
      .finally(() => { settingsLoading = null; });
  }
  await settingsLoading;
}

export function getSetting(key) {
  return settings.has(key) ? settings.get(key) : null;
}

export async function setSetting(key, value) {
  const v = value === undefined || value === null ? null : String(value);
  await run('INSERT INTO settings (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', [key, v]);
  settings.set(key, v);
}

export async function logActivity(companyId, userId, action, detail = '') {
  await run('INSERT INTO activity (company_id, user_id, action, detail) VALUES (?,?,?,?)', [companyId, userId, action, detail]);
}
