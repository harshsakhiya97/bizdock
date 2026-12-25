// Gemini calls for Sara: a platform-wide limit on parallel calls, automatic retry on rate limits,
// Google Search grounding, audio / video / YouTube input, and token logging for the admin cost view.
import { Buffer } from 'node:buffer';
import { env } from '../runtime.js';
import { run, getSetting } from '../db.js';
import { keyFor, inOno } from '../keyscope.js';
import { cfg } from './config.js';
import { JobError } from '../jobs.js';
import { claudeOpen, canClaude, claudeAsk, ORDERED, GEMINI_ONLY, listeningOrder, failKind } from '../claude.js';
import { order, good, busy, isBusy, isGoneModel } from '../geminiModels.js';

const BASE = env('GEMINI_BASE_URL') || 'https://generativelanguage.googleapis.com/v1beta';

// When the Gemini key has no quota for Google Search or for a model (free tier, no billing),
// Sara skips it for a while instead of failing every request.
const blocked = { search: 0, models: {} };
const BLOCK_MS = 30 * 60 * 1000;
export const aiBlocks = () => ({
  searchBlocked: blocked.search > Date.now(),
  modelsBlocked: Object.entries(blocked.models).filter(([, t]) => t > Date.now()).map(([m]) => m),
});
const isQuota = (status, msg) => status === 429 && /quota|billing|plan/i.test(msg);
const isGone = (status, msg) => status === 404 || /no longer available|not found|not supported|does not exist/i.test(msg);

// ---- simple semaphore ----
let active = 0;
const waiters = [];
async function slot() {
  while (active >= Math.max(1, cfg('sara_gemini_parallel'))) await new Promise((r) => waiters.push(r));
  active++;
}
function release() {
  active--;
  const w = waiters.shift();
  if (w) w();
}
export const aiLoad = () => ({ active, waiting: waiters.length });

const mainModel = () => getSetting('gemini_model') || 'gemini-flash-latest';
export const modelFor = (tier) => {
  const want = (tier === 'pro' ? cfg('sara_model_pro') : '') || cfg('sara_model_fast') || mainModel();
  return blocked.models[want] > Date.now() ? mainModel() : want;
};

function parseJSON(text) {
  const t = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  try { return JSON.parse(t); } catch {}
  const a = t.indexOf('{');
  const b = t.lastIndexOf('}');
  if (a >= 0 && b > a) { try { return JSON.parse(t.slice(a, b + 1)); } catch {} }
  const c = t.indexOf('[');
  const d = t.lastIndexOf(']');
  if (c >= 0 && d > c) { try { return JSON.parse(t.slice(c, d + 1)); } catch {} }
  return null;
}

// Strips em/en dashes and curly quotes (house style), everywhere in the JSON.
export function tidy(v) {
  if (Array.isArray(v)) return v.map(tidy);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, tidy(x)]));
  if (typeof v === 'string') return v.replace(/[—–]/g, '-').replace(/[“”]/g, '"').replace(/[‘’]/g, "'");
  return v;
}

/**
 * ask({ system, prompt, parts, tier:'fast'|'pro', json:true, schema, search:false, temperature, task, companyId, media })
 * parts: extra input parts (inlineData / fileData).  search: use Google Search grounding.
 * Returns { data | text, sources: [{title,url}] }.
 */
// Text the owner reads (reasons, rules, summaries) must be plain English. Spoken lines keep the creator's language.
const PLAIN_TASKS = /^(breakdown_|analysis_|rank_topics|pattern_report|plan$|research|editor_pack|suggest_competitors|milestone_topics|trend_search|style_autofill)/;
const PLAIN = '\nWRITING RULE: every explanation, reason, rule and summary you write must be in plain, simple English that a class 8 student understands: short sentences, common everyday words, no jargon or fancy words (never words like leverage, ubiquitous, algorithmic, paradigm, synergy, narrative arc). Lines meant to be spoken on camera (hooks, scripts, transcripts, quotes) stay exactly in the creator\'s own language.';
export async function ask(opts) {
  if (opts?.task && PLAIN_TASKS.test(opts.task) && opts.system && !opts.system.includes('WRITING RULE')) opts = { ...opts, system: opts.system + PLAIN };
  if (ORDERED.has(opts?.task)) return askInOrder(opts);
  const backup = !GEMINI_ONLY.has(opts.task) && canClaude(opts.parts || []) && (await claudeOpen());
  // Google Search is blocked on the Gemini key for now: Claude searches the web instead.
  if (opts.search && blocked.search > Date.now() && backup) {
    try { return await claudeAsk({ ...opts, search: true, task: opts.task || 'sara' }); } catch {}
  }
  try {
    return await geminiAsk(opts, backup);
  } catch (e) {
    if (!backup) throw e;
    // Gemini failed (quota, overload, no key, unreadable answer): the same request goes to Claude.
    try {
      return await claudeAsk({ ...opts, task: opts.task || 'sara' });
    } catch (ce) {
      const err = new JobError(`${e.message} (Claude backup also failed: ${ce.message})`, { retry: e.retry !== false });
      err.status = e.status;
      throw err;
    }
  }
}

// Fact check, reports, briefings: the levels of System Connections > AI order, one after the other
async function askInOrder(opts) {
  const { enabled, levels, failOn } = listeningOrder();
  if (!enabled) throw new JobError('AI for Listening is turned off in System Connections > AI order.');
  let last;
  for (const l of levels) {
    if (l.provider === 'claude' && !(await claudeOpen())) { last ||= new JobError("Claude is not connected, or this month's limit is used up."); continue; }
    try {
      return l.provider === 'claude' ? tidy(await claudeAsk({ ...opts, model: l.model })) : await geminiAsk({ ...opts, model: l.model || opts.model }, false);
    } catch (e) {
      last = e;
      if (!failOn.includes(failKind(e))) break;
    }
  }
  if (last instanceof JobError) throw last;
  throw Object.assign(new JobError(String(last?.message || last), { retry: true }), { status: last?.status });
}

async function geminiAsk(opts, backup) {
  const { search = false, tier = 'fast' } = opts;
  const useSearch = search && blocked.search <= Date.now();
  const list = order(opts.model || modelFor(tier));
  let last;
  for (const m of list) {
    try {
      const r = await askOnce({ ...opts, search: useSearch, model: m, tries: list.length > 1 ? 2 : 4 });
      good(m);
      return r;
    } catch (e) {
      const st = e.status || 0, msg = String(e.message || '');
      // Google Search not allowed on this key: answer from the model's own knowledge
      if (useSearch && (isQuota(st, msg) || st === 400 || st === 403)) {
        blocked.search = Date.now() + BLOCK_MS;
        if (backup) { try { return await claudeAsk({ ...opts, search: true, task: opts.task || 'sara' }); } catch {} }
        const r = await geminiAsk({ ...opts, search: false }, false);
        return { ...r, searchFallback: true };
      }
      last = e;
      if (isGoneModel(st, msg) || isQuota(st, msg)) { busy(m, isGoneModel(st, msg)); continue; }
      if (isBusy(st, msg)) { busy(m); continue; } // busy: the next Gemini model takes it
      throw e;
    }
  }
  throw last;
}

async function askOnce({ system, prompt, parts = [], json = true, schema = null, search = false, temperature = 0.6, task = 'sara', companyId = null, timeoutMs = 180000, mediaLow = false, model, tries = 4 }) {
  const key = keyFor('gemini_api_key');
  if (!key) throw new JobError('Gemini API key is not set. Admin: add it in Settings.');
  const generationConfig = { temperature };
  // Gemini does not allow a JSON schema together with Google Search, so with search we ask for JSON in the text.
  if (json && !search) {
    generationConfig.responseMimeType = 'application/json';
    if (schema) generationConfig.responseSchema = schema;
  }
  if (mediaLow) generationConfig.mediaResolution = 'MEDIA_RESOLUTION_LOW';
  const body = {
    systemInstruction: system ? { parts: [{ text: system }] } : undefined,
    contents: [{ role: 'user', parts: [...parts, { text: prompt }] }],
    generationConfig,
  };
  if (search) body.tools = [{ google_search: {} }];
  const logFail = async (ms, err) => { try { await run('INSERT INTO sara_ai_usage (company_id, task, model, input_tokens, output_tokens, search, ms, ok, error) VALUES (?,?,?,?,?,?,?,0,?)', [companyId, task, model, 0, 0, search ? 1 : 0, ms, String(err).slice(0, 300)]); } catch {} };

  let lastErr = '';
  let lastStatus = 0;
  for (let attempt = 1; attempt <= tries; attempt++) {
    await slot();
    const t0 = Date.now();
    let res, data;
    try {
      res = await fetch(`${BASE}/models/${encodeURIComponent(model)}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      data = await res.json().catch(() => ({}));
    } catch (e) {
      lastErr = e?.name === 'TimeoutError' ? 'Gemini took too long.' : 'Could not reach Gemini.';
      res = null;
    } finally {
      release();
    }
    const ms = Date.now() - t0;
    if (res && res.ok) {
      const cand = data?.candidates?.[0];
      const text = cand?.content?.parts?.map((p) => p.text || '').join('') || '';
      const um = data?.usageMetadata || {};
      try {
        const vals = [companyId, task, model, um.promptTokenCount || 0, (um.candidatesTokenCount || 0) + (um.thoughtsTokenCount || 0), search ? 1 : 0, ms];
        if (inOno()) await run('INSERT INTO sara_ai_usage (company_id, task, model, input_tokens, output_tokens, search, ms, oi) VALUES (?,?,?,?,?,?,?,1)', vals); // OnO's AI cost
        else await run('INSERT INTO sara_ai_usage (company_id, task, model, input_tokens, output_tokens, search, ms) VALUES (?,?,?,?,?,?,?)', vals);
      } catch {}
      const sources = [];
      for (const ch of cand?.groundingMetadata?.groundingChunks || []) {
        if (ch.web?.uri) sources.push({ title: ch.web.title || ch.web.uri, url: ch.web.uri });
      }
      if (!text) {
        lastErr = cand?.finishReason === 'SAFETY' ? 'Gemini refused this content.' : 'Gemini sent an empty answer.';
        await logFail(ms, lastErr);
        if (cand?.finishReason === 'SAFETY') break;
        continue;
      }
      if (!json) return { text: tidy(text), sources };
      const parsed = parseJSON(text);
      if (parsed == null) { lastErr = 'Gemini sent an unreadable answer.'; await logFail(ms, lastErr); continue; }
      return { data: tidy(parsed), sources };
    }
    if (res) {
      lastStatus = res.status;
      lastErr = `Gemini error: ${data?.error?.message || `HTTP ${res.status}`}`;
      await logFail(ms, lastErr);
      // A quota / billing limit or a removed model will not fix itself in a few seconds: stop now.
      if (isQuota(res.status, lastErr) || ![429, 500, 502, 503, 504].includes(res.status)) {
        const err = new JobError(lastErr);
        err.status = res.status;
        throw err;
      }
    } else {
      await logFail(ms, lastErr);
    }
    await new Promise((r) => setTimeout(r, 1500 * attempt * attempt + Math.random() * 1000));
  }
  const err = new JobError(lastErr || 'Gemini failed.', { retry: true });
  err.status = lastStatus;
  throw err;
}

// Input part helpers.
export const inlinePart = (buf, mimeType) => ({ inlineData: { mimeType, data: Buffer.from(buf).toString('base64') } });
export const youtubePart = (videoId, endSec) => ({
  fileData: { fileUri: `https://www.youtube.com/watch?v=${videoId}` },
  ...(endSec ? { videoMetadata: { startOffset: '0s', endOffset: `${Math.round(endSec)}s` } } : {}),
});
