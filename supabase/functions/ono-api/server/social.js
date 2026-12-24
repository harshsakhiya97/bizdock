// Listening for people without a login: the site's /ono-social page asks for one PIN. Only reading, only Listening.
// The PIN is not in the code: settings key `social_pin` holds sha256 of "<salt>:<pin>" as "<salt>:<hash>". A new PIN closes every open page.
import crypto from 'node:crypto';
import { Buffer } from 'node:buffer';
import { get, run, getSetting } from './db.js';
import { INTERNAL_KEY } from './runtime.js';

const HOURS = 12, now = () => Math.floor(Date.now() / 1000);
const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const sign = (until) => crypto.createHmac('sha256', INTERNAL_KEY()).update(`social|${until}|${getSetting('social_pin')}`).digest('hex');

// What the page may read. Anything not listed is closed: campaigns (costs), media, settings, the log.
export const OPEN = /^\/(?:watch\/\d+\/(?:numbers|posts|person|spread|brief)|alerts|reports(?:\/\d+)?)?\/?$/;

// Leaves out what only the team should see: who checked a post, their notes, where alerts are sent
const DROP = new Set(['note', 'review_note', 'created_by', 'decision_by', 'alertsTo', 'jobs', 'channels']), TEAM = new Set(['review_by', 'seen_by']);
export const clean = (v) => {
  if (Array.isArray(v)) return v.map(clean);
  if (!v || typeof v !== 'object' || v instanceof Date) return v;
  return Object.fromEntries(Object.entries(v).filter(([k]) => !DROP.has(k)).map(([k, x]) => [k, TEAM.has(k) ? (x ? 'the team' : null) : clean(x)]));
};

export function registerSocial(app, { pub, HttpError }) {
  app.post('/api/oi-social/open', pub(async (req, res) => {
    const [salt, hash] = String(getSetting('social_pin') || '').split(':');
    if (!salt || !hash || !INTERNAL_KEY()) throw new HttpError(503, 'This page is not switched on yet.');
    const who = crypto.createHash('sha256').update(`${salt}|${String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim()}`).digest('hex').slice(0, 24);
    const t = await get('SELECT COUNT(*) FILTER (WHERE who=? AND at > ?) AS mine, COUNT(*) AS everyone FROM social_tries WHERE at > ?', [who, now() - 900, now() - 3600]);
    if (Number(t.mine) >= 8 || Number(t.everyone) >= 200) throw new HttpError(429, 'Too many wrong PINs. Please wait 15 minutes and try again.');
    const pin = String(req.body?.pin || '').trim().slice(0, 60);
    if (!pin || !same(crypto.createHash('sha256').update(`${salt}:${pin}`).digest('hex'), hash)) {
      if (pin) { await run('INSERT INTO social_tries (who, at) VALUES (?,?)', [who, now()]); await run('DELETE FROM social_tries WHERE at < ?', [now() - 86400]); }
      throw new HttpError(401, 'Wrong PIN. Please try again.');
    }
    const until = now() + HOURS * 3600;
    res.json({ token: `${until}.${sign(until)}` });
  }));

  return (req, res, next) => {
    const [until, sig] = (req.headers.authorization || '').replace(/^Bearer\s+/i, '').split('.');
    if (!getSetting('social_pin') || !INTERNAL_KEY() || !/^\d{10}$/.test(until || '') || !sig || Number(until) < now() || !same(sign(until), sig)) return next(new HttpError(401, 'Please enter the PIN again.'));
    if (req.method !== 'GET' || !OPEN.test(req.path)) return next(new HttpError(403, 'This page is only for reading.'));
    req.user = { name: 'Social page' };
    req.social = true;
    const json = res.json.bind(res);
    res.json = (b) => json(clean(b));
    next();
  };
}
