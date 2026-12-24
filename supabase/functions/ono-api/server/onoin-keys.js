// OnO Intelligence > Integrations: OnO's own API keys. A saved key is used for all OnO work;
// an empty one means OnO keeps using the AI EMP key. Keys are shown masked; the full key is sent only when
// the owner presses Copy (one key at a time, written to the record log, never cached).
import { getSetting, setSetting } from './db.js';
import { OI_KEYS, OI_TEXT, ownKey } from './keyscope.js';
import { apifyTest, metaTest, ytTest, redditTest, gnewsApi, newsDataTest } from './sara/sources.js';
import { iclubTest } from './onoin-iclub.js';
import { maskKey } from './sara/config.js';
import { audit } from './onoin-records.js';

async function geminiTest(key) {
  const base = process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta';
  const r = await fetch(`${base}/models?pageSize=50`, { headers: { 'x-goog-api-key': key } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j?.error?.message || `Gemini said ${r.status}`);
  const n = (j.models || []).filter((m) => /gemini/i.test(m.name)).length;
  return `${n} Gemini models open on this key`;
}

const list = () => Object.entries(OI_KEYS).map(([k, [label, use, how]]) => {
  const own = ownKey(k), main = getSetting(k);
  return { key: k, label, use, how, text: OI_TEXT.has(k), set: !!own, shown: own ? (OI_TEXT.has(k) ? own : maskKey(own)) : '', fallback: !!main, using: own ? 'onO' : main ? 'aiemp' : 'none' };
});

export function registerOiKeys(app, { teams, pub, HttpError }) {
  for (const [base, mw] of teams) {
    app.get(`${base}/keys`, ...mw, pub(async (_req, res) => res.json({ keys: list() })));
    app.post(`${base}/keys`, ...mw, pub(async (req, res) => {
      const v = req.body?.values || {};
      for (const [k, raw] of Object.entries(v)) {
        if (!OI_KEYS[k] || raw == null) continue;
        const s = String(raw).trim();
        if (s === '') continue; // empty = keep what is saved
        if (s.length > 600) throw new HttpError(400, `${OI_KEYS[k][0]}: this looks too long for a key.`);
        await setSetting(`oi_key_${k}`, s === '-' ? '' : s);
      }
      res.json({ ok: true, keys: list() });
    }));
    app.post(`${base}/keys/copy`, ...mw, pub(async (req, res) => {
      const k = String(req.body?.key || '');
      if (!OI_KEYS[k]) throw new HttpError(400, 'Unknown key.');
      const v = ownKey(k);
      if (!v) throw new HttpError(404, 'Nothing is saved here for this one.');
      await audit('keys', null, req.user?.name || req.user?.email || 'Admin', `Copied the ${OI_KEYS[k][0]} key`);
      res.set('Cache-Control', 'no-store').json({ value: v });
    }));
    app.post(`${base}/keys/test`, ...mw, pub(async (req, res) => {
      const k = String(req.body?.key || '');
      if (!OI_KEYS[k]) throw new HttpError(400, 'Unknown key.');
      const value = String(req.body?.value || '').trim() || ownKey(k);
      if (!value) throw new HttpError(400, 'Paste the key first, or save one. ');
      try {
        const msg = k === 'gemini_api_key' ? await geminiTest(value) : k === 'apify_token' ? await apifyTest(value) : k === 'youtube_api_key' ? await ytTest(value)
          : k === 'meta_ig_token' ? await metaTest(value, String(req.body?.igId || '').trim() || ownKey('meta_ig_user_id') || getSetting('meta_ig_user_id'))
            : k === 'iclub_api_key' ? await iclubTest(value) : k === 'reddit_client_secret' ? await redditTest(String(req.body?.clientId || '').trim() || ownKey('reddit_client_id'), value)
              : k === 'gnews_api_key' ? (await gnewsApi(value, '__test', 1), 'OK') : k === 'newsdata_api_key' ? await newsDataTest(value) : null;
        if (msg == null) throw new Error('This one has no test. Save it; it is used as it is.');
        res.json({ ok: true, message: `Connected: ${msg}` });
      } catch (e) { throw new HttpError(400, `Test failed: ${String(e.message || e).slice(0, 300)}`); }
    }));
  }
}
