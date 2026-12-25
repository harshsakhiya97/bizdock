// Who may use the panel (/oi-panel): the CRM's own login. The person's token goes to the database function ono_panel_me,
// which checks it and answers with what their team's access allows. The server checks it on every call.
const env = (k) => (typeof Deno !== 'undefined' ? Deno.env.get(k) : process.env[k]);
const seen = new Map(); // token -> { at, me }: asked again after 30 seconds

async function whoIs(token) {
  const c = seen.get(token);
  if (c && Date.now() - c.at < 30000) return c.me;
  const r = await fetch(`${env('SUPABASE_URL')}/rest/v1/rpc/ono_panel_me`, { method: 'POST', headers: { apikey: env('SUPABASE_ANON_KEY'), Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: '{}' });
  if (r.status >= 500) throw new Error(`ono_panel_me: ${r.status}`);
  const me = r.ok ? await r.json() : null;
  if (seen.size > 500) seen.clear();
  if (me) seen.set(token, { at: Date.now(), me });
  return me;
}

// The access a call needs. Anything not listed is closed.
export function needs(path, method, body) {
  const read = method === 'GET', p = path.replace(/\/+$/, '');
  if (/^\/listen(\/|$)/.test(p)) return [read ? 'listen' : 'listen_edit'];
  if (/^\/rates(\/|$)/.test(p)) return [read ? 'rates' : 'rates_edit'];
  if (p === '/status' && read) return ['cpv', 'data'];
  if (p === '/settings') return Object.keys(body || {}).every((k) => k === 'cpv') ? ['cpv_edit'] : ['data_edit'];
  if (p === '/run' || /^\/(creators|apify-read|iclub)/.test(p)) return [read ? 'data' : 'data_edit'];
  if (/^\/brands?$/.test(p) && read) return ['brands'];
  if (/^\/keys(\/|$)/.test(p) || (p === '/claude' && read)) return ['keys'];
  return [];
}

export function registerTeam(_app, { HttpError }) {
  const panel = async (req, _res, next) => {
    try {
      const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
      const me = token ? await whoIs(token) : null;
      if (!me) return next(new HttpError(401, 'Please log in again.'));
      const path = (req.baseUrl + req.path).replace(/^\/api\/oi-panel/, '');
      if (!needs(path, req.method, req.body).some((k) => me.can?.[k])) return next(new HttpError(403, "Your role doesn't include this."));
      req.user = { id: me.id, name: me.name, email: me.email, oi: true };
      next();
    } catch (e) { next(e); }
  };
  return { panel, owner: (_req, _res, next) => next() }; // `needs` already asked for the right access
}
