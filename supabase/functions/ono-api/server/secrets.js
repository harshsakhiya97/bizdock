// This function's own secrets: the database login `ono_api` and the key for its background calls.
// Both are made in the database (private.ono_secrets) and read once at start with the service role.
const env = (k) => (typeof Deno !== 'undefined' ? Deno.env.get(k) : process.env[k]);
let got = null;
async function read() {
  if (got) return got;
  if (env('DATABASE_URL')) return (got = { internal_key: env('INTERNAL_KEY') || '' }); // local test
  const key = env('SUPABASE_SERVICE_ROLE_KEY');
  const r = await fetch(`${env('SUPABASE_URL')}/rest/v1/rpc/ono_api_secrets`, { method: 'POST', headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: '{}' });
  if (!r.ok) throw new Error(`ono_api_secrets: ${r.status}`);
  return (got = await r.json());
}
export async function dbUrl() {
  const s = await read();
  if (env('DATABASE_URL')) return env('DATABASE_URL');
  const u = new URL(env('SUPABASE_DB_URL'));
  // postgres (direct) or postgres.<project> (pooler)
  u.username = decodeURIComponent(u.username).replace(/^postgres/, 'ono_api');
  u.password = s.db_password;
  return u.toString();
}
export const internalKey = () => got?.internal_key || '';
