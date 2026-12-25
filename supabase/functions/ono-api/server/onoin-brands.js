// Brand research: which reel belongs to which brand.
// Sure: the brand is the partner Instagram shows on the post, or its account is tagged in the caption. For a brand that is in
// Instagram's list of the creator's past partners, a caption with the brand's name counts too.
const J = (x, d) => { try { return JSON.parse(x) ?? d; } catch { return d; } };
const flat = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/g, '');
const core = (s) => flat(s).replace(/(india|official|channel)$/, '');
/** one brand under one key: "dyson_india" and "Dyson India" are the same */
export const brandKey = (name) => flat(name) || String(name || '').toLowerCase().trim();
const COMMON = new Set(['instagram', 'facebook', 'youtube', 'whatsapp', 'threads', 'creators', 'fashion', 'india', 'beauty', 'health',
  'noise', 'trends', 'nothing', 'titan', 'apple', 'sugar', 'dream', 'orient', 'vogue', 'style', 'theater', 'google', 'amazon', 'savana', 'spotlight', 'comet', 'flair']); // everyday words: only a tag counts
const tagsOf = (p) => [p.b, ...(p.at || []), ...[...String(p.x || '').matchAll(/@([A-Za-z0-9._]{2,30})/g)].map((m) => m[1])].filter(Boolean);

export function isFor(brand, p) {
  const k = flat(brand.name), c = core(brand.name);
  if (!k) return false;
  if (p.b && p.p && brand.from !== 'meta') return flat(p.b) === k; // Instagram names the partner itself
  if (tagsOf(p).some((t) => flat(t) === k || (c.length > 3 && core(t) === c))) return true;
  if (brand.from !== 'meta' || k.length < 5 || COMMON.has(k)) return false;
  const words = String(brand.name).toLowerCase().normalize('NFKD').match(/[a-z0-9]+/g) || [];
  return new RegExp(`(^|[^a-z0-9])${words.join('[^a-z0-9]*')}`).test(String(p.x || '').toLowerCase());
}

/** what to keep of a fresh reading: paid posts and posts for a past partner, with the ones kept before */
export function keepBrandPosts(old, raw, brands) {
  const all = new Map((J(old, []) || []).map((p) => [p.u, p]));
  for (const p of raw) if (p.u && ((p.p && tagsOf(p).length) || brands.some((b) => isFor(b, p)))) all.set(p.u, { u: p.u, t: p.t, v: p.v, l: p.l, c: p.c, p: p.p ? 1 : 0, ...(p.b ? { b: p.b } : {}), at: (p.at || []).slice(0, 6), x: p.x });
  const list = [...all.values()].sort((a, b) => b.t - a.t).slice(0, 40);
  return list.length ? JSON.stringify(list) : null;
}

/** the reels of one creator for one brand, newest first */
export function reelsFor(brand, c) {
  const all = new Map();
  for (const p of [...(J(c.brand_posts, []) || []), ...(J(c.posts, []) || [])]) if (p.u && (brand.from === 'meta' || p.p) && isFor(brand, p)) all.set(p.u, { u: p.u, t: p.t, v: p.v, l: p.l, c: p.c, paid: !!p.p });
  return [...all.values()].sort((a, b) => b.t - a.t);
}
