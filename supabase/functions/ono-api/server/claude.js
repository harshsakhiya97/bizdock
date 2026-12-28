// Claude (Anthropic), key from System Connections > Claude API. The fact check, reports and briefings (ORDERED)
// follow System Connections > AI order (Gemini first, then Claude, unless changed there); it is the backup for other small jobs. Bulk jobs (GEMINI_ONLY) never use it (only sorting creators does, with its own switch: jobTag in onoin.js), and it stops for the month at its US$ limit. Claude also does web search when Gemini's Google Search is not
// available on the key, so research and dates stay grounded.
// Claude cannot listen to audio or watch video: those requests (Sara breakdowns) stay Gemini-only.
import { env } from './runtime.js';
import { run, all, getSetting } from './db.js';
import { inOno } from './keyscope.js';

const BASE = env('ANTHROPIC_BASE_URL') || 'https://api.anthropic.com';
export const CLAUDE_MODELS = [
  ['claude-sonnet-5-6', 'Claude Sonnet 5.6 (recommended: good and fast)'],
  ['claude-haiku-5-5', 'Claude Haiku 5.5 (cheapest)'],
  ['claude-opus-5-6', 'Claude Opus 5.6 (best, costs more)'],
];
export const DEFAULT_CLAUDE = 'claude-sonnet-5-6';

export class ClaudeError extends Error {}
// Admin switch (claude_backup = '0'): Claude is not called at all, by any part of the platform (Yash too). Off since 22 Dec 2026.
export const claudeOff = () => getSetting('claude_backup') === '0';
export const claudeKey = () => (claudeOff() ? '' : getSetting('claude_api_key') || '');
export const claudeModel = () => getSetting('claude_model') || DEFAULT_CLAUDE;
// Backup is on when a key is saved and the admin has not switched it off.
export const claudeReady = () => !!claudeKey() && getSetting('claude_backup') !== '0';

export const ORDERED = new Set(['ol_check', 'ol_report', 'ol_brief', 'ol_campaign']);
export const GEMINI_ONLY = new Set(['ol_read', 'oi_tag', 'oi_gender']); // thousands of calls
/** the Listening row of System Connections > AI order, copied to settings by a database trigger; not saved yet = Gemini, then Claude */
export function listeningOrder() {
  let r = {}; try { r = JSON.parse(getSetting('ai_order_listening') || '{}') || {}; } catch {}
  const levels = (Array.isArray(r.levels) ? r.levels : []).filter((l) => l?.provider === 'gemini' || l?.provider === 'claude');
  return { enabled: r.enabled !== false, levels: levels.length ? levels : [{ provider: 'gemini' }, { provider: 'claude' }], failOn: Array.isArray(r.fail_on) ? r.fail_on : ['busy', 'error', 'bad_answer', 'not_connected'] };
}
/** why a call failed, in AI order's words */
export const failKind = (e) => { const m = String(e?.message || ''), s = Number(e?.status) || 0; return /not set/i.test(m) ? 'not_connected' : /unreadable|empty answer/i.test(m) ? 'bad_answer' : [429, 503, 529].includes(s) || /quota|high demand|overloaded/i.test(m) ? 'busy' : 'error'; };
// Anthropic's list price, US$ for 1 million tokens (25 Dec 2026); older models cost more, unknown ones are counted at the highest price
const price = (m) => (/haiku-5/.test(m) ? [0.1, 0.5] : /haiku/.test(m) ? [1, 5] : /sonnet-5/.test(m) ? [2, 10] : /sonnet/.test(m) ? [3, 15] : /opus-5-[5-9]/.test(m) ? [4, 20] : /opus-(5|4-[5-8])/.test(m) ? [5, 25] : /fable/.test(m) ? [10, 50] : [15, 75]);
export const claudeUsd = (model, i, o) => { const [a, b] = price(String(model)); return (Number(i) * a + Number(o) * b) / 1e6; };
export const claudeLimit = () => { const v = getSetting('claude_month_usd'), n = Number(v); return v && Number.isFinite(n) && n >= 0 ? n : 5; };
/** US$ used this month (India time), from our own log */
export async function claudeSpent() {
  const rows = await all("SELECT model, COALESCE(SUM(input_tokens),0) AS i, COALESCE(SUM(output_tokens),0) AS o FROM sara_ai_usage WHERE model LIKE 'claude:%' AND to_char(created_at::timestamp + interval '330 minutes', 'YYYY-MM') = ? GROUP BY model", [new Date(Date.now() + 330 * 60000).toISOString().slice(0, 7)]);
  return rows.reduce((t, r) => t + claudeUsd(r.model, r.i, r.o), 0);
}
/** a key is saved and this month's limit is not used up */
export async function claudeOpen() {
  if (!claudeReady()) return false;
  try { return (await claudeSpent()) < claudeLimit(); } catch { return false; }
}

// Gemini schema (type: 'STRING' ...) -> JSON Schema for Claude's tool input.
export function toJsonSchema(s) {
  if (!s || typeof s !== 'object') return {};
  const t = String(s.type || '').toLowerCase();
  const out = {};
  if (t) out.type = s.nullable ? [t, 'null'] : t;
  if (s.enum) out.enum = s.enum;
  if (s.description) out.description = s.description;
  if (t === 'object') {
    out.properties = Object.fromEntries(Object.entries(s.properties || {}).map(([k, v]) => [k, toJsonSchema(v)]));
    if (s.required?.length) out.required = s.required;
  }
  if (t === 'array') out.items = toJsonSchema(s.items || { type: 'STRING' });
  return out;
}

function parseJSON(text) {
  const t = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  try { return JSON.parse(t); } catch {}
  const a = t.indexOf('{');
  const b = t.lastIndexOf('}');
  if (a >= 0 && b > a) { try { return JSON.parse(t.slice(a, b + 1)); } catch {} }
  return null;
}

// Gemini input parts -> Claude content blocks. Returns null when a part is something Claude cannot read.
export function toBlocks(parts = []) {
  const out = [];
  for (const p of parts) {
    const d = p?.inlineData;
    if (d && d.mimeType === 'application/pdf') out.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: d.data } });
    else if (d && /^image\/(png|jpe?g|gif|webp)$/.test(d.mimeType)) out.push({ type: 'image', source: { type: 'base64', media_type: d.mimeType.replace('jpg', 'jpeg'), data: d.data } });
    else if (p?.text) out.push({ type: 'text', text: p.text });
    else return null; // audio, video, YouTube links
  }
  return out;
}
export const canClaude = (parts = []) => toBlocks(parts) !== null;

async function call(body, timeoutMs) {
  let res;
  try {
    res = await fetch(`${BASE}/v1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': claudeKey(), 'anthropic-version': '2023-06-01' },
      body: JSON.stringify(body, (_k, v) => (typeof v === 'string' ? v.toWellFormed() : v)), // an emoji cut in half is refused as broken JSON
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw new ClaudeError(e?.name === 'TimeoutError' ? 'Claude took too long.' : 'Could not reach Claude.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new ClaudeError(`Claude error: ${data?.error?.message || `HTTP ${res.status}`}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

/**
 * claudeAsk({ system, prompt, messages, parts, schema, json, search, temperature, task, companyId, timeoutMs })
 * Same shape as Sara's ask(): returns { data | text, sources, provider: 'claude' }.
 */
export async function claudeAsk({ system, prompt, messages, parts = [], schema = null, json = true, search = false, temperature, task = 'ai', companyId = null, timeoutMs = 170000, maxTokens = 8000, model: want = '' }) {
  if (!claudeKey()) throw new ClaudeError('Claude API key is not set.');
  const blocks = toBlocks(parts);
  if (!blocks) throw new ClaudeError('Claude cannot read audio or video.');
  const model = /^claude/.test(want || '') ? want : claudeModel();
  const msgs = messages?.length
    ? messages.map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content }))
    : [{ role: 'user', content: [...blocks, { type: 'text', text: prompt }] }];
  const body = { model, max_tokens: maxTokens, system: system || undefined, messages: msgs };
  if (typeof temperature === 'number') body.temperature = Math.min(1, Math.max(0, temperature));
  let useTool = json && schema && !search;
  if (useTool) {
    body.tools = [{ name: 'answer', description: 'Give the final answer in this exact structure.', input_schema: toJsonSchema(schema) }];
    body.tool_choice = { type: 'tool', name: 'answer' };
  } else if (search) {
    body.tools = [{ type: 'web_search_20250305', name: 'web_search', max_uses: 6, user_location: { type: 'approximate', country: 'IN', timezone: 'Asia/Kolkata' } }];
    if (json) body.system = `${system || ''}\n\nAfter searching, reply with only the JSON, no other text.`.trim();
  } else if (json) {
    body.system = `${system || ''}\n\nReply with only valid JSON, no other text.`.trim();
  }

  const t0 = Date.now();
  let data;
  let inTok = 0;
  let outTok = 0;
  const log = async (ok, error) => {
    try {
      await run('INSERT INTO sara_ai_usage (company_id, task, model, input_tokens, output_tokens, search, ms, ok, error, oi) VALUES (?,?,?,?,?,?,?,?,?,?)',
        [companyId, task, `claude:${model}`, inTok, outTok, search ? 1 : 0, Date.now() - t0, ok ? 1 : 0, error ? String(error).slice(0, 300) : null, inOno() ? 1 : 0]);
    } catch {}
  };
  try {
    for (let turn = 0; turn < 4; turn++) {
      // Newer models refuse some options. Drop what the model refuses and try again (at most 3 fixes).
      for (let fix = 0; ; fix++) {
        try {
          data = await call(body, timeoutMs);
          break;
        } catch (e) {
          if (fix >= 3 || e.status !== 400) throw e;
          if (/temperature/i.test(e.message) && body.temperature !== undefined) delete body.temperature;
          else if (/tool_choice/i.test(e.message) && useTool) {
            delete body.tools;
            delete body.tool_choice;
            body.system = `${system || ''}\n\nReply with only valid JSON (no other text) that matches this JSON Schema:\n${JSON.stringify(toJsonSchema(schema))}`.trim();
            useTool = false;
          } else throw e;
        }
      }
      inTok += data?.usage?.input_tokens || 0;
      outTok += data?.usage?.output_tokens || 0;
      // a long web search can pause; send it back to continue
      if (data?.stop_reason === 'pause_turn') { body.messages = [...body.messages, { role: 'assistant', content: data.content }]; continue; }
      break;
    }
  } catch (e) {
    await log(false, e.message);
    throw e;
  }
  const content = data?.content || [];
  const sources = [];
  for (const b of content) {
    if (b.type === 'web_search_tool_result' && Array.isArray(b.content)) for (const r of b.content) if (r.url) sources.push({ title: r.title || r.url, url: r.url });
  }
  const seen = new Set();
  const uniq = sources.filter((s) => (seen.has(s.url) ? false : seen.add(s.url))).slice(0, 30);
  if (useTool) {
    const tu = content.find((b) => b.type === 'tool_use' && b.name === 'answer');
    if (!tu?.input) { await log(false, 'no structured answer'); throw new ClaudeError('Claude sent an empty answer.'); }
    await log(true);
    return { data: tu.input, sources: uniq, provider: 'claude' };
  }
  const text = content.filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
  if (!text) { await log(false, 'empty'); throw new ClaudeError('Claude sent an empty answer.'); }
  if (!json) { await log(true); return { text, sources: uniq, provider: 'claude' }; }
  const parsed = parseJSON(text);
  if (parsed == null) { await log(false, 'unreadable JSON'); throw new ClaudeError('Claude sent an unreadable answer.'); }
  await log(true);
  return { data: parsed, sources: uniq, provider: 'claude' };
}

export async function testClaude(key, model) {
  let res;
  try {
    res = await fetch(`${BASE}/v1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: model || DEFAULT_CLAUDE, max_tokens: 10, messages: [{ role: 'user', content: 'Reply with the word OK.' }] }),
      signal: AbortSignal.timeout(30000),
    });
  } catch {
    throw new ClaudeError('Could not reach Claude.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ClaudeError(data?.error?.message || `HTTP ${res.status}`);
  return true;
}
