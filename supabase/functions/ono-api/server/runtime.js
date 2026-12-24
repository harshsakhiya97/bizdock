// Where the server runs: Supabase Edge Function (Deno) or plain Node (local testing).
export const IS_EDGE = typeof Deno !== 'undefined' && !!Deno.env.get('SUPABASE_URL');
export const env = (k) => (typeof Deno !== 'undefined' ? Deno.env.get(k) : process.env[k]);

// Keep work going after the response is sent (edge functions stop otherwise).
export function waitUntil(promise) {
  const p = Promise.resolve(promise).catch((e) => console.error('background:', e?.message || e));
  if (typeof EdgeRuntime !== 'undefined' && EdgeRuntime.waitUntil) EdgeRuntime.waitUntil(p);
  return p;
}

// Shared secret for internal calls (cron -> tick, pump -> one job). Set as an edge function secret.
import { internalKey } from './secrets.js';
export const INTERNAL_KEY = () => internalKey();

// POST to our own API (another edge function call, with its own time limit).
export async function callSelf(path, body = {}) {
  const base = env('SELF_URL') || `${env('SUPABASE_URL')}/functions/v1`;
  const res = await fetch(`${base}${path.replace(/^\/api\//, '/ono-api/')}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-internal-key': INTERNAL_KEY(), 'x-region': env('EDGE_REGION') || 'ap-south-1' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${res.status} ${text.slice(0, 200)}`);
  try { return JSON.parse(text); } catch { return {}; }
}

export const uptime = () => (typeof process !== 'undefined' && process.uptime ? Math.round(process.uptime()) : 0);
