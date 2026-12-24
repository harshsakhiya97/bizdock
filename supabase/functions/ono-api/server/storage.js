// File storage: Supabase Storage on the server, the local data/ folder when testing on a PC.
// Buckets: cvs (candidate CV files), sara-media (cached Instagram / YouTube thumbnails). Both private.
import { IS_EDGE, env } from './runtime.js';

const base = () => `${env('SUPABASE_URL')}/storage/v1`;
const key = () => env('SUPABASE_SERVICE_ROLE_KEY') || env('SERVICE_ROLE_KEY') || '';
const useCloud = () => IS_EDGE || !!env('STORAGE_URL_TEST');
const enc = (k) => k.split('/').map(encodeURIComponent).join('/');

// Heavy media lives in a second Supabase project (own 5 GB egress), so the main project (database, login, API)
// never gets restricted because of files. WhatsApp template media (wa-media) stays in the main project on purpose.
const MEDIA_BUCKETS = new Set();
export function storageFor(bucket) {
  if (MEDIA_BUCKETS.has(bucket) && env('MEDIA_SUPABASE_URL') && env('MEDIA_SERVICE_ROLE_KEY')) {
    return { base: `${env('MEDIA_SUPABASE_URL')}/storage/v1`, key: env('MEDIA_SERVICE_ROLE_KEY') };
  }
  return { base: base(), key: key() };
}

let fsMod = null;
let pathMod = null;
async function local() {
  if (!fsMod) {
    fsMod = await import('node:fs');
    pathMod = await import('node:path');
  }
  const root = pathMod.join(process.cwd(), 'data');
  return { fs: fsMod, path: pathMod, file: (bucket, k) => pathMod.join(root, bucket === 'cvs' ? 'cvs' : bucket, k) };
}

export async function putObject(bucket, k, buf, contentType = 'application/octet-stream') {
  if (useCloud()) {
    const st = storageFor(bucket);
    const r = await fetch(`${st.base}/object/${bucket}/${enc(k)}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${st.key}`, apikey: st.key, 'Content-Type': contentType, 'x-upsert': 'true' },
      body: buf,
    });
    if (!r.ok) throw new Error(`Storage upload failed (${r.status}): ${(await r.text()).slice(0, 200)}`);
    return;
  }
  const L = await local();
  const f = L.file(bucket, k);
  L.fs.mkdirSync(L.path.dirname(f), { recursive: true });
  L.fs.writeFileSync(f, buf);
}

// Returns { buf, type } or null when missing.
export async function getObject(bucket, k) {
  if (useCloud()) {
    const st = storageFor(bucket);
    const r = await fetch(`${st.base}/object/${bucket}/${enc(k)}`, { headers: { Authorization: `Bearer ${st.key}`, apikey: st.key } });
    if (r.status === 404 || r.status === 400) return null;
    if (!r.ok) throw new Error(`Storage read failed (${r.status})`);
    return { buf: new Uint8Array(await r.arrayBuffer()), type: r.headers.get('content-type') || 'application/octet-stream' };
  }
  const L = await local();
  const f = L.file(bucket, k);
  if (!L.fs.existsSync(f)) return null;
  return { buf: L.fs.readFileSync(f), type: 'application/octet-stream' };
}

export async function removeObject(bucket, k) {
  try {
    if (useCloud()) {
      const st = storageFor(bucket);
      await fetch(`${st.base}/object/${bucket}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${st.key}`, apikey: st.key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ prefixes: [k] }),
      });
      return;
    }
    const L = await local();
    L.fs.rmSync(L.file(bucket, k), { force: true });
  } catch {}
}
