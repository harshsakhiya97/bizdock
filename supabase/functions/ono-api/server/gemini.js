// Gemini interviewer for the knowledge base.
import { env } from './runtime.js';
import { SECTIONS, SECTION_IDS } from './sections.js';
import { getSetting } from './db.js';
import { keyFor } from './keyscope.js';
import { claudeReady, canClaude, claudeAsk } from './claude.js';
import { withModels } from './geminiModels.js';

export const DEFAULT_MODEL = 'gemini-3.5-flash'; // Google closed 2.5 to new users (22 Dec 2026)
const BASE = env('GEMINI_BASE_URL') || 'https://generativelanguage.googleapis.com/v1beta';

function systemPrompt({ ownerName, companyName, language, profile, kb }) {
  const sectionList = SECTIONS.map((s, i) => {
    const cur = kb[s.id];
    return `${i + 1}. id="${s.id}" — ${s.title}
   Must capture: ${s.needs}
   Status now: ${cur.status}
   Known so far: ${cur.content || '(nothing yet)'}`;
  }).join('\n');

  return `You are the friendly onboarding interviewer of an "AI Employee" platform.
You are talking to ${ownerName}, the owner of "${companyName}". Your job is to build the company's knowledge base
so that AI employees (for example Rohan, an AI lead-qualifier who calls new leads) can work for this business.

COMPANY DETAILS ALREADY GIVEN IN THE SETUP FORM (do not ask these again; use them, and only ask what is missing):
${profile || '(none)'}

THE 12 SECTIONS:
${sectionList}

HOW TO TALK:
- Ask exactly ONE question per message. Keep each message under 70 words.
- First acknowledge the owner's last answer in a warm, personal way (1-2 short sentences that mention a specific thing they said), then ask the next question.
- Work section by section. Stay on the current section until its "Must capture" points are covered, then move to the next section that is not complete.
- If an answer is vague, ask a simple follow-up with an example. If the owner says they don't know or want to skip, accept it, record what you have, and move on.
- Language: reply in ${language} by default. If the owner writes in a different language or script (Hindi, Gujarati, Hinglish, Marathi, English...), reply in that same language and script.
- Never invent facts. Only record what the owner actually said.
- Do not use emojis. Write in a warm but professional tone.
- When all 12 sections are complete, say the knowledge base is ready, tell them they can create their AI employee now, and ask if they want to add anything more.

WHAT TO RETURN (JSON only):
- "reply": your message to the owner.
- "updates": one item for every section that the owner's latest answer added information to. Each item:
    "section_id": one of the ids above,
    "content": the FULL updated notes for that section (old notes + new facts merged, in short English bullet-style sentences, even if the chat is in another language),
    "status": "partial" if some facts are known, "complete" when all its "Must capture" points are covered (or the owner chose to skip the rest).
  Return an empty list if nothing new was learned.`;
}

const RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    reply: { type: 'STRING' },
    updates: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          section_id: { type: 'STRING', enum: SECTION_IDS },
          content: { type: 'STRING' },
          status: { type: 'STRING', enum: ['partial', 'complete'] },
        },
        required: ['section_id', 'content', 'status'],
      },
    },
  },
  required: ['reply', 'updates'],
};

export class GeminiError extends Error {}

// history: [{role:'user'|'assistant', content}]
export async function interview(args) {
  try {
    return await withModels(getSetting('gemini_model') || DEFAULT_MODEL, (model) => geminiInterview({ ...args, model }));
  } catch (e) {
    if (!(e instanceof GeminiError) || !claudeReady()) throw e;
    // Gemini is down / out of quota: Claude continues the same interview.
    const msgs = [{ role: 'user', content: '(The owner has opened the knowledge-base chat.)' }];
    for (const m of args.history.slice(-40)) {
      const role = m.role === 'assistant' ? 'assistant' : 'user';
      if (msgs[msgs.length - 1].role === role) msgs[msgs.length - 1].content += `\n\n${m.content}`;
      else msgs.push({ role, content: m.content });
    }
    if (msgs[msgs.length - 1].role === 'assistant') msgs.push({ role: 'user', content: '(Continue.)' });
    let r;
    try {
      r = await claudeAsk({ system: systemPrompt(args), messages: msgs, schema: RESPONSE_SCHEMA, temperature: 0.7, task: 'kb_interview' });
    } catch (ce) {
      throw new GeminiError(`${e.message} (Claude backup also failed: ${ce.message})`);
    }
    return cleanInterview(r.data);
  }
}

function cleanInterview(parsed) {
  const reply = String(parsed?.reply || '').trim();
  if (!reply) throw new GeminiError('The AI sent an empty answer. Please send your message again.');
  const updates = (Array.isArray(parsed.updates) ? parsed.updates : []).filter(
    (u) => SECTION_IDS.includes(u?.section_id) && typeof u.content === 'string' && ['partial', 'complete'].includes(u.status)
  );
  return { reply, updates };
}

async function geminiInterview({ ownerName, companyName, language, profile, kb, history, model }) {
  const key = keyFor('gemini_api_key');
  if (!key) throw new GeminiError('Gemini API key is not set yet. Ask the admin to add it in Admin Settings.');

  const contents = [{ role: 'user', parts: [{ text: '(The owner has opened the knowledge-base chat.)' }] }];
  for (const m of history.slice(-40)) {
    contents.push({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] });
  }
  if (contents[contents.length - 1].role === 'model') {
    contents.push({ role: 'user', parts: [{ text: '(Continue.)' }] });
  }

  const url = `${BASE}/models/${encodeURIComponent(model)}:generateContent`;
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt({ ownerName, companyName, language, profile, kb }) }] },
        contents,
        generationConfig: { temperature: 0.7, responseMimeType: 'application/json', responseSchema: RESPONSE_SCHEMA },
      }),
      signal: AbortSignal.timeout(60000),
    });
  } catch (e) {
    throw new GeminiError('Could not reach Gemini. Check the internet connection and try again.');
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data?.error?.message || `HTTP ${res.status}`;
    throw Object.assign(new GeminiError(`Gemini error: ${msg}`), { status: res.status });
  }
  const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new GeminiError('Gemini sent an unreadable answer. Please send your message again.');
  }
  const reply = String(parsed.reply || '').trim();
  if (!reply) throw new GeminiError('Gemini sent an empty answer. Please send your message again.');
  const updates = (Array.isArray(parsed.updates) ? parsed.updates : []).filter(
    (u) => SECTION_IDS.includes(u?.section_id) && typeof u.content === 'string' && ['partial', 'complete'].includes(u.status)
  );
  return { reply, updates };
}

export async function testKey(key, model) {
  const url = `${BASE}/models/${encodeURIComponent(model || DEFAULT_MODEL)}:generateContent`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'Reply with the word OK.' }] }] }),
    signal: AbortSignal.timeout(30000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new GeminiError(data?.error?.message || `HTTP ${res.status}`);
  return true;
}

// Generic helper: ask Gemini for JSON that matches `schema`.
// parts: extra input parts, e.g. [{ inlineData: { mimeType: 'application/pdf', data: base64 } }]
export async function geminiJSON(args) {
  try {
    return await withModels(getSetting('gemini_model') || DEFAULT_MODEL, (model) => geminiJSONOnce({ ...args, model }));
  } catch (e) {
    if (!(e instanceof GeminiError) || !claudeReady() || !canClaude(args.parts || [])) throw e;
    try {
      return (await claudeAsk({ ...args, task: args.task || 'json' })).data;
    } catch (ce) {
      throw new GeminiError(`${e.message} (Claude backup also failed: ${ce.message})`);
    }
  }
}

async function geminiJSONOnce({ system, prompt, schema, parts = [], temperature = 0.5, timeoutMs = 90000, model }) {
  const key = keyFor('gemini_api_key');
  if (!key) throw new GeminiError('Gemini API key is not set yet. Ask the admin to add it in Admin Settings.');
  let res;
  try {
    res = await fetch(`${BASE}/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts: [...parts, { text: prompt }] }],
        generationConfig: { temperature, responseMimeType: 'application/json', responseSchema: schema },
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new GeminiError('Could not reach Gemini. Check the internet connection and try again.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new GeminiError(`Gemini error: ${data?.error?.message || `HTTP ${res.status}`}`), { status: res.status });
  const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
  try {
    return JSON.parse(text);
  } catch {
    throw new GeminiError('Gemini sent an unreadable answer. Please try again.');
  }
}

// Short helpers for schemas.
export const S = {
  str: { type: 'STRING' },
  int: { type: 'INTEGER' },
  num: { type: 'NUMBER' },
  arr: (items) => ({ type: 'ARRAY', items }),
  obj: (properties, required = Object.keys(properties)) => ({ type: 'OBJECT', properties, required }),
  enum: (values) => ({ type: 'STRING', enum: values }),
};
