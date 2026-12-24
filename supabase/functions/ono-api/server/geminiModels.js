// Which Gemini model to use. Claude is switched off (Harsh, 22 Dec): when a Gemini model is busy
// ("high demand", 429, 5xx, timeout) the same request goes to the next Gemini model, and a busy model rests for 5 minutes.
// The list: Admin setting gemini_fallbacks (comma separated). The model that answers best is kept first.
import { getSetting } from './db.js';

const DEFAULT_LIST = 'gemini-3.5-flash-lite,gemini-3.5-flash,gemini-flash-lite-latest,gemini-flash-latest,gemini-2.5-flash'; // 2.5 is closed to new users (Google, 22 Dec 2026)
const rest = {}; // model -> time until it is tried again
const stats = {}; // model -> recent results, 1 = answered, 0 = failed
const REST_MS = 5 * 60e3, GONE_MS = 24 * 3600e3;

export const isBusy = (status, msg = '') => [0, 429, 500, 502, 503, 504].includes(Number(status) || 0) || /high demand|overloaded|unavailable|took too long|could not reach|resource has been exhausted|try again later|empty answer|unreadable/i.test(msg);
export const isGoneModel = (status, msg = '') => status === 404 || /no longer available|is not found|not supported for generateContent|does not exist/i.test(msg);
const note = (m, ok) => { const s = (stats[m] ||= []); s.push(ok ? 1 : 0); if (s.length > 40) s.shift(); };
const rate = (m) => { const s = stats[m] || []; return s.length < 6 ? 1 : s.reduce((a, b) => a + b, 0) / s.length; };
export const good = (m) => note(m, true);
export const busy = (m, gone = false) => { note(m, false); rest[m] = Date.now() + (gone ? GONE_MS : REST_MS); };

// first = the model the task asked for. Resting models go last, as a final try.
export function order(first) {
  const list = [...new Set([first, getSetting('gemini_model'), ...String(getSetting('gemini_fallbacks') || DEFAULT_LIST).split(',')].map((m) => String(m || '').trim()).filter((m) => /^[\w.\-]+$/.test(m)))];
  const now = Date.now(), free = list.filter((m) => !(rest[m] > now)), resting = list.filter((m) => rest[m] > now && rest[m] - now < GONE_MS - REST_MS);
  // keep the asked model first while it answers well; otherwise the one that answers best leads
  const sorted = free.length && rate(free[0]) < 0.5 ? [...free].sort((a, b) => rate(b) - rate(a)) : free;
  return [...sorted, ...resting.sort((a, b) => rest[a] - rest[b])].slice(0, 6);
}
export const modelHealth = () => Object.fromEntries(Object.keys({ ...stats, ...rest }).map((m) => [m, { answered: Math.round(rate(m) * 100), restingSec: Math.max(0, Math.round(((rest[m] || 0) - Date.now()) / 1000)) }]));

// Runs fn(model) on the models in order until one answers. fn throws errors with .status.
export async function withModels(first, fn) {
  let last;
  for (const m of order(first)) {
    try { const r = await fn(m); good(m); return r; } catch (e) {
      last = e;
      const st = e.status || 0, msg = String(e.message || '');
      if (isGoneModel(st, msg)) { busy(m, true); continue; }
      if (isBusy(st, msg)) { busy(m); continue; }
      throw e; // not a busy model (bad request, safety, no key): another model will not help
    }
  }
  throw last;
}
