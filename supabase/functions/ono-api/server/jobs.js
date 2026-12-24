// Background job queue (stored in the database, so nothing is lost on restart).
// Long work (Instagram scraping, transcripts, script writing, market scans) runs here instead of
// inside the web request, so 300-400 owners can click at the same time without the server hanging.
//
// Limits (Admin > Sara > Queue): jobs_max_parallel (whole platform), jobs_per_company,
// per-type limits (jobs_type_<type>), jobs_timeout_sec, jobs_paused.
import { all, get, run, transaction, getSetting, setSetting, loadSettings } from './db.js';
import { runScoped } from './keyscope.js';

import { IS_EDGE, waitUntil, callSelf, env } from './runtime.js';

const PROCESS_ID = `${IS_EDGE ? 'edge' : 'node'}-${Math.random().toString(36).slice(2, 10)}`;
// Supabase Edge Functions stop after ~400 s (Pro plan; 150 s on Free), so a job gets a little less than that.
const EDGE_JOB_SEC = Number((typeof Deno !== 'undefined' ? Deno.env.get('EDGE_JOB_SEC') : env('EDGE_JOB_SEC')) || 380);

export class JobError extends Error {
  // retry: true = try again later (network / rate limit). false = fail now (bad input, no credits).
  constructor(message, { retry = false } = {}) {
    super(message);
    this.retry = retry;
  }
}

// Thrown by a job that must wait for outside work (e.g. an Apify run): it is put back in the queue and
// continues later from what it saved with ctx.save(), without using up an attempt.
export class JobYield extends Error {
  constructor(message = 'Waiting', { afterSec = 15 } = {}) {
    super(message);
    this.afterSec = afterSec;
  }
}

const handlers = new Map(); // type -> { fn, label, defaultLimit }
const running = new Map(); // jobs running in THIS process: id -> { type, company_id }

const num = (k, d) => {
  const v = Number(getSetting(k));
  return Number.isFinite(v) && v > 0 ? v : d;
};
export const queueSettings = () => ({
  maxParallel: num('jobs_max_parallel', 4),
  perCompany: num('jobs_per_company', 2),
  timeoutSec: IS_EDGE ? Math.min(num('jobs_timeout_sec', 600), EDGE_JOB_SEC) : num('jobs_timeout_sec', 600),
  paused: getSetting('jobs_paused') === '1',
});

export function registerJob(type, fn, { label = type, limit = 4 } = {}) {
  handlers.set(type, { fn, label, defaultLimit: limit });
}
// Tiny job used to test the queue end to end (cron -> pump -> worker).
registerJob('system_ping', async () => ({ pong: new Date().toISOString() }), { label: 'System test', limit: 2 });

export const jobTypes = () => [...handlers.entries()].map(([type, h]) => ({ type, label: h.label, limit: num(`jobs_type_${type}`, h.defaultLimit) }));

// Adds a job. With dedupeKey, an identical job that is already waiting or running is reused.
export async function enqueue(type, { companyId = null, userId = null, payload = {}, priority = 5, dedupeKey = null, delaySec = 0, maxAttempts = 2 } = {}) {
  if (dedupeKey) {
    const same = await get("SELECT id FROM jobs WHERE dedupe_key=? AND status IN ('queued','running') ORDER BY id DESC LIMIT 1", [dedupeKey]);
    if (same) return same.id;
  }
  const id = await run(
    `INSERT INTO jobs (company_id, user_id, type, payload, priority, dedupe_key, max_attempts, run_after) VALUES (?,?,?,?,?,?,?, datetime('now', ?))`,
    [companyId, userId, type, JSON.stringify(payload), priority, dedupeKey, maxAttempts, `+${Math.max(0, Math.round(delaySec))} seconds`]
  );
  kick();
  return id;
}

export async function jobPublic(j) {
  if (!j) return null;
  let result = null;
  try { result = j.result ? JSON.parse(j.result) : null; } catch {}
  const ahead = j.status === 'queued' ? (await get("SELECT COUNT(*) AS n FROM jobs WHERE status='queued' AND id<?", [j.id])).n : 0;
  return { id: j.id, type: j.type, status: j.status, progress: j.progress, error: j.error, result, attempts: j.attempts, ahead, created_at: j.created_at, started_at: j.started_at, finished_at: j.finished_at };
}
export const getJob = async (id) => await get('SELECT * FROM jobs WHERE id=?', [id]);

async function finish(id, status, { result = null, error = null } = {}) {
  await run("UPDATE jobs SET status=?, result=?, error=?, finished_at=datetime('now') WHERE id=?", [status, result == null ? null : JSON.stringify(result), error, id]);
}

async function runOne(job) {
  const h = handlers.get(job.type);
  running.set(job.id, { type: job.type, company_id: job.company_id });
  const { timeoutSec } = queueSettings();
  const ctx = {
    job,
    payload: (() => { try { return JSON.parse(job.payload || '{}'); } catch { return {}; } })(),
    // Time by which a long job should save its state and yield (leaves room before the hard limit).
    deadline: Date.now() + Math.max(30, timeoutSec - 30) * 1000,
    save: async (patch) => {
      Object.assign(ctx.payload, patch);
      await run('UPDATE jobs SET payload=? WHERE id=?', [JSON.stringify(ctx.payload), job.id]);
    },
    progress: (text) => run('UPDATE jobs SET progress=? WHERE id=?', [String(text).slice(0, 300), job.id]).catch(() => {}),
    isCancelled: async () => (await get('SELECT status FROM jobs WHERE id=?', [job.id]))?.status === 'cancelled',
  };
  let timer;
  try {
    if (!h) throw new JobError(`No worker for job type "${job.type}".`);
    const result = await Promise.race([
      runScoped(/^o[il]_/.test(job.type), () => h.fn(ctx)), // OnO jobs use OnO keys when set; others never do
      new Promise((_, rej) => { timer = setTimeout(() => rej(new JobError('This took too long and was stopped. Please try again.', { retry: true })), timeoutSec * 1000); }),
    ]);
    if (!(await ctx.isCancelled())) await finish(job.id, 'done', { result: result ?? {} });
  } catch (e) {
    if (e instanceof JobYield && !(await ctx.isCancelled())) {
      const yields = (ctx.payload._yields || 0) + 1;
      if (yields <= 80) {
        ctx.payload._yields = yields;
        await run("UPDATE jobs SET status='queued', attempts=GREATEST(attempts-1,0), payload=?, progress=?, run_after=datetime('now', ?) WHERE id=?",
          [JSON.stringify(ctx.payload), String(e.message).slice(0, 300), `+${e.afterSec} seconds`, job.id]);
        return;
      }
    }
    const msg = String(e?.message || e).slice(0, 500);
    const retry = e instanceof JobError ? e.retry : true;
    if (!(e instanceof JobError)) console.error(`[job ${job.id} ${job.type}]`, e);
    if (await ctx.isCancelled()) {
      // leave as cancelled
    } else if (retry && job.attempts < job.max_attempts) {
      const wait = 30 * job.attempts * job.attempts; // 30s, 120s, ...
      await run("UPDATE jobs SET status='queued', error=?, progress=?, run_after=datetime('now', ?) WHERE id=?", [msg, 'Waiting to retry', `+${wait} seconds`, job.id]);
    } else {
      await finish(job.id, 'failed', { error: msg });
    }
  } finally {
    clearTimeout(timer);
    running.delete(job.id);
    if (!IS_EDGE) setImmediate(kick);
  }
}

// Starts waiting jobs. Limits are counted from the database, so many server copies (edge functions) share them.
// One pump at a time across all copies (transaction advisory lock).
let pumping = false;
export async function pump() {
  if (pumping) return 0;
  pumping = true;
  const started = [];
  try {
    await loadSettings();
    const s = queueSettings();
    if (s.paused) return 0;
    await transaction(async () => {
      const lock = await get('SELECT pg_try_advisory_xact_lock(424242) AS ok');
      if (!lock?.ok) return;
      const busy = await all("SELECT type, company_id, COUNT(*) AS n FROM jobs WHERE status='running' GROUP BY type, company_id");
      const perType = {};
      const perCo = {};
      let total = 0;
      for (const r of busy) {
        perType[r.type] = (perType[r.type] || 0) + r.n;
        if (r.company_id) perCo[r.company_id] = (perCo[r.company_id] || 0) + r.n;
        total += r.n;
      }
      let free = s.maxParallel - total;
      if (free <= 0) return;
      const limits = Object.fromEntries(jobTypes().map((t) => [t.type, t.limit]));
      const waiting = await all("SELECT id, type, company_id FROM jobs WHERE status='queued' AND run_after <= datetime('now') ORDER BY priority ASC, id ASC LIMIT 200");
      for (const j of waiting) {
        if (free <= 0) break;
        if (!handlers.has(j.type)) continue;
        if ((perType[j.type] || 0) >= (limits[j.type] || 4)) continue;
        if (j.company_id && (perCo[j.company_id] || 0) >= s.perCompany) continue;
        const token = `${PROCESS_ID}:${j.id}:${Date.now()}`;
        const n = await run("UPDATE jobs SET status='running', claim=?, attempts=attempts+1, started_at=datetime('now'), progress=COALESCE(progress,'Started') WHERE id=? AND status='queued'", [token, j.id]);
        if (!n) continue;
        perType[j.type] = (perType[j.type] || 0) + 1;
        if (j.company_id) perCo[j.company_id] = (perCo[j.company_id] || 0) + 1;
        free--;
        started.push({ id: j.id, token });
      }
    });
  } catch (e) {
    console.error('Job queue error:', e);
  } finally {
    pumping = false;
  }
  // Run each job: here (Node) or in its own edge function call (Supabase), so each gets the full time limit.
  for (const { id, token } of started) {
    if (IS_EDGE) {
      await callSelf(`/api/internal/job/${id}`, { token }).catch(async (e) => {
        console.error(`dispatch job ${id}:`, e.message);
        await run("UPDATE jobs SET status='queued', attempts=GREATEST(attempts-1,0), progress='Waiting' WHERE id=? AND claim=?", [id, token]).catch(() => {});
      });
    } else {
      const job = await get('SELECT * FROM jobs WHERE id=? AND claim=?', [id, token]);
      if (job) runOne(job);
    }
  }
  return started.length;
}

// Called by /api/internal/job/:id (edge): run one claimed job in the background of this call.
export async function runClaimed(id, token) {
  const job = await get("SELECT * FROM jobs WHERE id=? AND claim=? AND status='running'", [id, token]);
  if (!job || running.has(job.id)) return false;
  await loadSettings();
  waitUntil(runOne(job).then(() => pump()).catch((e) => console.error('job', id, e)));
  return true;
}

// Ask for a pump soon (after enqueue / finish), without making the caller wait.
export function kick() {
  waitUntil(pump().catch(() => {}));
}

// Jobs stuck in "running" (the server copy died or hit its time limit) go back to the queue.
// Only old ones: another copy may still be working on recent ones.
export async function recoverStuck() {
  const limit = queueSettings().timeoutSec + 120;
  await run("UPDATE jobs SET status='queued', progress='Restarted' WHERE status='running' AND started_at < datetime('now', ?)", [`-${limit} seconds`]);
}
export async function cleanupJobs() {
  await run("DELETE FROM jobs WHERE status IN ('done','failed','cancelled') AND created_at < datetime('now','-14 days')");
}
if (!IS_EDGE) {
  setTimeout(() => loadSettings().then(recoverStuck).catch(() => {}), 1000).unref?.();
  setInterval(() => recoverStuck().catch(() => {}), 60000).unref?.();
  setInterval(() => pump().catch(() => {}), 1500).unref?.();
  setInterval(() => cleanupJobs().catch(() => {}), 6 * 3600 * 1000).unref?.();
}

export async function queueStats() {
  const byStatus = Object.fromEntries((await all('SELECT status, COUNT(*) AS n FROM jobs GROUP BY status')).map((r) => [r.status, r.n]));
  const byType = await all(`SELECT type,
      COUNT(*) FILTER (WHERE status='queued') AS queued, COUNT(*) FILTER (WHERE status='running') AS running,
      COUNT(*) FILTER (WHERE status='done' AND finished_at >= datetime('now','-1 day')) AS done_24h,
      COUNT(*) FILTER (WHERE status='failed' AND finished_at >= datetime('now','-1 day')) AS failed_24h
    FROM jobs GROUP BY type`);
  const labels = Object.fromEntries(jobTypes().map((t) => [t.type, t]));
  return {
    settings: queueSettings(),
    byStatus,
    byType: byType.map((r) => ({ ...r, label: labels[r.type]?.label || r.type, limit: labels[r.type]?.limit ?? null })),
    types: jobTypes(),
    runningNow: byStatus.running || 0,
  };
}

export function registerJobRoutes(app, { owner, admin, HttpError }) {
  app.get('/api/jobs/:id', owner, async (req, res) => {
    const j = await get('SELECT * FROM jobs WHERE id=? AND company_id=?', [Number(req.params.id), req.user.company_id]);
    if (!j) throw new HttpError(404, 'Task not found.');
    res.json({ job: await jobPublic(j) });
  });

  app.get('/api/admin/jobs', admin, async (req, res) => {
    const status = ['queued', 'running', 'done', 'failed', 'cancelled'].includes(req.query.status) ? req.query.status : null;
    const rows = await all(
      `SELECT j.id, j.company_id, j.type, j.status, j.progress, j.error, j.attempts, j.created_at, j.started_at, j.finished_at, c.name AS company_name
       FROM jobs j LEFT JOIN companies c ON c.id=j.company_id ${status ? 'WHERE j.status=?' : ''} ORDER BY j.id DESC LIMIT 150`,
      status ? [status] : []
    );
    res.json({ stats: await queueStats(), jobs: rows });
  });

  app.put('/api/admin/jobs/settings', admin, async (req, res) => {
    const b = req.body || {};
    const setNum = async (k, v, min, max) => {
      if (v == null || v === '') return;
      const n = Math.round(Number(v));
      if (!Number.isFinite(n) || n < min || n > max) throw new HttpError(400, `${k}: enter a number from ${min} to ${max}.`);
      await setSetting(k, String(n));
    };
    await setNum('jobs_max_parallel', b.maxParallel, 1, 200);
    await setNum('jobs_per_company', b.perCompany, 1, 50);
    await setNum('jobs_timeout_sec', b.timeoutSec, 60, 3600);
    if (b.paused != null) await setSetting('jobs_paused', b.paused ? '1' : '0');
    for (const t of jobTypes()) if (b.typeLimits && b.typeLimits[t.type] != null) await setNum(`jobs_type_${t.type}`, b.typeLimits[t.type], 1, 200);
    kick();
    res.json({ stats: await queueStats() });
  });

  app.post('/api/admin/jobs/:id/retry', admin, async (req, res) => {
    await run("UPDATE jobs SET status='queued', error=NULL, attempts=0, run_after=datetime('now'), progress='Retry by admin' WHERE id=? AND status IN ('failed','cancelled')", [Number(req.params.id)]);
    kick();
    res.json({ ok: true });
  });
  app.post('/api/admin/jobs/retry-failed', admin, async (_req, res) => {
    await run("UPDATE jobs SET status='queued', error=NULL, attempts=0, run_after=datetime('now'), progress='Retry by admin' WHERE status='failed' AND finished_at >= datetime('now','-1 day')");
    kick();
    res.json({ ok: true });
  });
  app.post('/api/admin/jobs/:id/cancel', admin, async (req, res) => {
    await run("UPDATE jobs SET status='cancelled', finished_at=datetime('now') WHERE id=? AND status IN ('queued','running')", [Number(req.params.id)]);
    res.json({ ok: true });
  });
}
