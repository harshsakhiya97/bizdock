// social-tracker: Reports → Social media (ported from AI EMP's "Tara", 14 Dec 2026).
// Reads the public numbers of a workspace's social accounts once a day and keeps one row per account per day
// (public.social_snaps) plus the recent posts (public.social_posts).
//   Instagram: Meta Business Discovery (free), else Apify (personal accounts)
//   YouTube: YouTube Data API (rounded subscribers); exact count after "Connect YouTube" (YouTube Analytics)
//   Facebook page: the connected page's token ("Connect Facebook"), else the Meta token, else the public page, else Apify
//   X, LinkedIn (person / company), Threads: Apify actors
//   Telegram channel: public t.me/s page · WhatsApp channel: public channel page (followers only)
// Keys: BizDock's own Meta app / Google app / YouTube API key are saved once in admin.bizdock.in → System Connections
// (public.platform_secrets, service role only) and used first; a workspace's own keys in System Connections → "Social media
// tracker" stay as a fallback. Apify (Threads, X, LinkedIn) is always the workspace's own token.
// With BizDock's keys the logins come back through bizdock.in/connect/facebook/callback and /connect/google/callback
// (bizdock.in sends the browser on to …/social-tracker/fb-callback and /google-callback).
// Instagram: accounts linked to a connected Facebook page are added by Connect Facebook and read with the page's token.
//
// Calls:
//   cron (x-cron-secret): { action: 'sync', id, days? }              read one account now (the 5-minute tick sends these);
//                                                                   days: also pull every post of the last N days (max 30)
//   app (signed-in member who can see Reports):
//     { action: 'add', tenant_id, platform, handle, label?, grp?, mine? }   track an account (then reads it)
//     { action: 'update', id, label?, grp?, mine?, main?, goal?, goal_by? }  name / section / mine / main (★) / goal
//     { action: 'archive', id }                                            stop tracking (the history stays)
//     { action: 'refresh', id } · { action: 'refresh_all', tenant_id, platforms? }   read now
//     { action: 'manual', id, day, followers, posts?, views? }             type a reading in (any account)
//     { action: 'yt_connect' | 'fb_connect', tenant_id, return_to }        → { url } of the Google / Facebook login
//     { action: 'yt_remove' | 'fb_remove', id }                            forget a connected channel / page
//     { action: 'link_create', tenant_id, grp?, note?, days? } · { action: 'link_stop', id }
//     { action: 'setup', tenant_id }  → which sign-ins / keys are ready (youtube, facebook, youtube_key, apify)
//   anyone with a share link: { action: 'pub_info', token } · { action: 'pub_connect', token, kind: 'youtube'|'facebook', return_to }
//   GET …/social-tracker/google-callback · GET …/social-tracker/fb-callback   (the logins come back here)
// A separate function: no other function is changed.
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2.49.4'

type Row = Record<string, unknown>
type Db = SupabaseClient
const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SELF = `${SUPABASE_URL}/functions/v1/social-tracker`
const GOOGLE_CB = `${SELF}/google-callback`
const FB_CB = `${SELF}/fb-callback`
// BizDock's own apps send the logins back to bizdock.in, which forwards here
const BIZ_GOOGLE_CB = 'https://bizdock.in/connect/google/callback'
const BIZ_FB_CB = 'https://bizdock.in/connect/facebook/callback'
const GRAPH = 'https://graph.facebook.com/v23.0'
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-secret',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
const fail = (message: string, status = 400) => json({ error: message }, status)
class Stop extends Error {}

export const PLATFORMS: Record<string, { label: string; hint: string; unit: string; posts?: boolean }> = {
  instagram: { label: 'Instagram', hint: '@username or instagram.com/username', unit: 'followers' },
  youtube: { label: 'YouTube', hint: '@handle or youtube.com/@handle', unit: 'subscribers' },
  x: { label: 'X (Twitter)', hint: '@handle or x.com/handle', unit: 'followers' },
  linkedin: { label: 'LinkedIn (person)', hint: 'linkedin.com/in/your-name', unit: 'followers' },
  linkedin_company: { label: 'LinkedIn (company page)', hint: 'linkedin.com/company/name', unit: 'followers' },
  facebook: { label: 'Facebook page', hint: 'facebook.com/pagename', unit: 'followers' },
  telegram: { label: 'Telegram channel', hint: 't.me/channelname (public channel)', unit: 'subscribers' },
  whatsapp: { label: 'WhatsApp channel', hint: 'whatsapp.com/channel/… link', unit: 'followers', posts: false },
  threads: { label: 'Threads', hint: '@username or threads.net/@username', unit: 'followers' },
  manual: { label: 'Other (numbers typed in)', hint: 'Any name, e.g. Instagram broadcast channel', unit: 'followers', posts: false },
}

// ---------- the workspace's keys (System Connections → Social media tracker) ----------
type Cfg = {
  youtube_api_key: string; meta_ig_token: string; meta_ig_user_id: string; apify_token: string; apify_on: boolean; apify_every_days: number
  google_client_id: string; google_client_secret: string; fb_app_id: string; fb_app_secret: string; fb_config_id: string
  google_cb: string; fb_cb: string
  apify_profile_actor: string; apify_profile_actor_backup: string; actors: Record<string, Row>
}
async function cfgOf(db: Db, tenant: string): Promise<Cfg> {
  const { data } = await db.from('integrations').select('config, is_enabled').eq('tenant_id', tenant).eq('provider', 'social_tracker').maybeSingle()
  const c = ((data as { config?: Row; is_enabled?: boolean } | null)?.is_enabled === false ? {} : ((data as { config?: Row } | null)?.config ?? {})) as Record<string, string>
  const s = (k: string) => String(c[k] ?? '').trim()
  let actors: Record<string, Row> = {}
  try { actors = s('actors') ? JSON.parse(s('actors')) : {} } catch { actors = {} }
  // BizDock's own keys first (admin.bizdock.in → System Connections: Google app, Meta app; public.platform_secrets)
  const { data: pk } = await db.from('platform_secrets').select('key, value')
    .in('key', ['GOOGLE_OAUTH_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_SECRET', 'YOUTUBE_API_KEY', 'META_SOCIAL_APP_ID', 'META_SOCIAL_APP_SECRET', 'META_SOCIAL_CONFIG_ID'])
  const pf = new Map(((pk ?? []) as { key: string; value: string | null }[]).map((r) => [r.key, String(r.value ?? '').trim()]))
  const g = (k: string) => pf.get(k) || ''
  const bizMeta = !!(g('META_SOCIAL_APP_ID') && g('META_SOCIAL_APP_SECRET'))
  const bizGoogle = !!(g('GOOGLE_OAUTH_CLIENT_ID') && g('GOOGLE_OAUTH_CLIENT_SECRET'))
  return {
    youtube_api_key: g('YOUTUBE_API_KEY') || s('youtube_api_key'), meta_ig_token: s('meta_ig_token'), meta_ig_user_id: s('meta_ig_user_id'),
    apify_token: s('apify_token'), apify_on: s('apify_on') !== 'No', apify_every_days: Math.max(1, Math.min(7, Number(s('apify_every_days')) || 2)),
    google_client_id: bizGoogle ? g('GOOGLE_OAUTH_CLIENT_ID') : s('google_client_id'), google_client_secret: bizGoogle ? g('GOOGLE_OAUTH_CLIENT_SECRET') : s('google_client_secret'),
    fb_app_id: bizMeta ? g('META_SOCIAL_APP_ID') : s('fb_app_id'), fb_app_secret: bizMeta ? g('META_SOCIAL_APP_SECRET') : s('fb_app_secret'),
    fb_config_id: bizMeta ? g('META_SOCIAL_CONFIG_ID') : s('fb_config_id'),
    google_cb: bizGoogle ? BIZ_GOOGLE_CB : GOOGLE_CB, fb_cb: bizMeta ? BIZ_FB_CB : FB_CB,
    apify_profile_actor: s('apify_profile_actor') || 'dami_studio~instagram-profile-scraper',
    apify_profile_actor_backup: s('apify_profile_actor_backup') || 'apify~instagram-profile-scraper',
    actors,
  }
}

// ---------- tokens kept server-side (public.social_secrets: no row security policy, service role only) ----------
async function secretPut(db: Db, tenant: string, kind: string, value: string, id?: string | null): Promise<string> {
  if (id) {
    const { data } = await db.from('social_secrets').update({ value, updated_at: new Date().toISOString() }).eq('id', id).select('id').maybeSingle()
    if (data) return id
  }
  const { data, error } = await db.from('social_secrets').insert({ tenant_id: tenant, kind, value }).select('id').single()
  if (error) throw new Error(error.message)
  return (data as { id: string }).id
}
async function secretGet(db: Db, id: string | null | undefined): Promise<string | null> {
  if (!id) return null
  const { data } = await db.from('social_secrets').select('value').eq('id', id).maybeSingle()
  return (data as { value?: string } | null)?.value ?? null
}

// ---------- helpers ----------
function num(v: unknown): number | null {
  if (v == null || v === '') return null
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v) : null
  const s = String(v).replace(/,/g, '').trim()
  const m = s.match(/^([\d.]+)\s*([KMBL]|lakh|cr|crore)?/i)
  if (!m) return null
  const mult = ({ k: 1e3, m: 1e6, b: 1e9, l: 1e5, lakh: 1e5, cr: 1e7, crore: 1e7 } as Record<string, number>)[String(m[2] || '').toLowerCase()] || 1
  const n = Number(m[1]) * mult
  return Number.isFinite(n) ? Math.round(n) : null
}
function findNum(o: unknown, keys: string[], depth = 3): number | null {
  if (!o || typeof o !== 'object' || depth < 0) return null
  for (const k of keys) {
    let v: unknown = o
    for (const p of k.split('.')) v = (v as Row | undefined)?.[p]
    const n = num(v)
    if (n != null) return n
  }
  for (const v of Object.values(o as Row)) if (v && typeof v === 'object' && !Array.isArray(v)) { const n = findNum(v, keys, depth - 1); if (n != null) return n }
  return null
}
function findStr(o: unknown, keys: string[]): string {
  for (const k of keys) {
    let v: unknown = o
    for (const p of k.split('.')) v = (v as Row | undefined)?.[p]
    if (typeof v === 'string' && v.trim()) return v.trim()
  }
  return ''
}
// an account's picture in whatever an Apify actor returns: a real image address only (not a photo page or a post)
const PIC_KEYS = ['profilePicUrlHD', 'profilePicture', 'profile_picture', 'profilePicUrl', 'profile_pic_url_hd', 'profile_pic_url', 'profilePictureUrl', 'profile_picture_url',
  'profileImageUrl', 'profile_image_url_https', 'profile_image_url', 'avatarUrl', 'avatar', 'logoUrl', 'logo_url', 'logo', 'companyLogo', 'company_logo', 'hd_profile_pic_versions', 'picture', 'image']
const isImg = (u: string) => /^https:\/\//i.test(u) && !/facebook\.com\/(photo|[^?#]*\/photos)/i.test(u) && !/\/(posts?|reel|p|status)\//i.test(u)
function picOf(o: unknown, depth = 3): string {
  if (!o || typeof o !== 'object' || depth < 0) return ''
  const one = (v: unknown): string => {
    if (typeof v === 'string') return isImg(v.trim()) ? v.trim() : ''
    if (Array.isArray(v)) { for (const x of v) { const u = one(x); if (u) return u } return '' }
    if (v && typeof v === 'object') return one((v as Row).url) || one((v as Row).src) || one((v as Row).image) || one((v as Row).uri)
    return ''
  }
  for (const k of PIC_KEYS) { const u = one((o as Row)[k]); if (u) return u }
  for (const k of ['author', 'user', 'owner', 'basic_info', 'profile', 'company', 'data']) { const u = picOf((o as Row)[k], depth - 1); if (u) return u }
  return ''
}
/** text safe to save: no null characters, no half emoji (a lone surrogate) */
function clean<T>(v: T): T {
  if (typeof v === 'string') return v.replace(/\u0000/g, '').replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '') as T
  if (Array.isArray(v)) return v.map(clean) as T
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v as Row).map(([k, x]) => [k, clean(x)])) as T
  return v
}
const tsOf = (v: unknown): number => {
  if (v == null || v === '') return 0
  if (typeof v === 'object') { const o = v as Row; return tsOf(o.timestamp ?? o.date ?? o.iso) }
  const n = Number(v)
  if (Number.isFinite(n) && n > 0) return n > 1e12 ? Math.round(n / 1000) : Math.round(n)
  const t = Date.parse(String(v).replace(' ', 'T'))
  return Number.isFinite(t) ? Math.round(t / 1000) : 0
}
const istDay = (ms = Date.now()) => new Date(ms + 330 * 60_000).toISOString().slice(0, 10)
const FOLLOW_KEYS = ['followers', 'followersCount', 'followers_count', 'follower_count', 'followerCount', 'author.followers', 'user.followers_count', 'basic_info.follower_count', 'stats.follower_count', 'followers_count_raw']
const FOLLOWING_KEYS = ['following', 'followingCount', 'following_count', 'follows_count', 'friendsCount', 'author.following']
const POSTS_KEYS = ['statusesCount', 'postsCount', 'tweetsCount', 'media_count', 'posts_count', 'author.statusesCount']
type Post = { key: string; url: string; text: string; at: number; views: number | null; likes: number | null; comments: number | null; shares: number | null }
type Read = { followers?: number | null; following?: number | null; posts?: number | null; views?: number | null; source?: string; profile?: Row; extra?: Row | null; posts_list?: Post[] }
function normPost(it: Row): Post | null {
  const url = findStr(it, ['url', 'postUrl', 'post_url', 'twitterUrl', 'link', 'permalink', 'topLevelUrl', 'facebookUrl'])
  const key = String(it.id || it.postId || it.post_id || it.urn || it.activity_urn || it.shortcode || url || '').slice(0, 200)
  if (!key) return null
  return {
    key, url: url.slice(0, 500),
    text: findStr(it, ['text', 'fullText', 'full_text', 'content', 'postText', 'message', 'caption', 'commentary']).replace(/\s+/g, ' ').slice(0, 600),
    at: tsOf(it.createdAt ?? it.created_at ?? it.posted_at ?? it.postedAt ?? it.time ?? it.timestamp ?? it.publishedAt ?? it.date),
    views: findNum(it, ['viewCount', 'views', 'viewsCount', 'playCount', 'videoViewCount', 'videoPlayCount', 'impressions', 'stats.views'], 1),
    likes: findNum(it, ['likeCount', 'likes', 'likesCount', 'favoriteCount', 'favorite_count', 'reactionsCount', 'reactions', 'stats.total_reactions', 'stats.like', 'engagement.total_reactions', 'topReactionsCount'], 1),
    comments: findNum(it, ['replyCount', 'comments', 'commentsCount', 'comment_count', 'stats.comments', 'engagement.comments'], 1),
    shares: findNum(it, ['retweetCount', 'reposts', 'shares', 'sharesCount', 'repostCount', 'stats.reposts', 'engagement.shares', 'quoteCount'], 1),
  }
}
async function getHtml(url: string) {
  const r = await fetch(url, { headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9' }, redirect: 'follow', signal: AbortSignal.timeout(25000) })
  if (!r.ok) throw new Stop(`The page did not open (${r.status}).`)
  return r.text()
}
const decode = (s: string) =>
  String(s || '').replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&#039;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim()
const meta = (html: string, prop: string) => decode((html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]+content=["']([^"']*)`, 'i')) || [])[1] || '')

// ---------- handle from what the person pastes ----------
function parseYt(s: string): { id?: string; handle?: string } | null {
  const t = String(s || '').trim()
  let m = t.match(/(UC[A-Za-z0-9_-]{22})/)
  if (m) return { id: m[1] }
  m = t.match(/youtube\.com\/@([A-Za-z0-9._-]+)/i) || t.match(/^@?([A-Za-z0-9._-]{3,60})$/)
  if (m) return { handle: '@' + m[1] }
  return null
}
const cleanIg = (s: string) => {
  let u = String(s || '').trim()
  const m = u.match(/instagram\.com\/([A-Za-z0-9._]+)/i)
  if (m) u = m[1]
  u = u.replace(/^@/, '').replace(/[/?#].*$/, '').toLowerCase()
  if (['reel', 'reels', 'p', 'stories', 'explore', 'channel'].includes(u)) return ''
  return /^[a-z0-9._]{1,30}$/.test(u) ? u : ''
}
export function cleanHandle(platform: string, raw: string): { handle: string; url: string } | null {
  const s = String(raw || '').trim()
  const pick = (re: RegExp) => (s.match(re) || [])[1] || ''
  switch (platform) {
    case 'instagram': { const h = cleanIg(s); return h ? { handle: h, url: `https://www.instagram.com/${h}/` } : null }
    case 'youtube': {
      const c = pick(/youtube\.com\/c\/([A-Za-z0-9._-]{2,100})/i)
      const p = parseYt(c ? '@' + c : s)
      return p ? { handle: (p.id || p.handle)!, url: p.id ? `https://www.youtube.com/channel/${p.id}` : `https://www.youtube.com/${p.handle}` } : null
    }
    case 'x': { const h = pick(/(?:x|twitter)\.com\/@?([A-Za-z0-9_]{1,15})/i) || pick(/^@?([A-Za-z0-9_]{1,15})$/); return h ? { handle: h, url: `https://x.com/${h}` } : null }
    case 'linkedin': { const h = pick(/linkedin\.com\/in\/([^/?#]+)/i) || pick(/^@?([A-Za-z0-9-_%]{3,100})$/); return h ? { handle: decodeURIComponent(h), url: `https://www.linkedin.com/in/${h}/` } : null }
    case 'linkedin_company': { const h = pick(/linkedin\.com\/(?:company|showcase|school)\/([^/?#]+)/i) || pick(/^@?([A-Za-z0-9-_%]{2,100})$/); return h ? { handle: decodeURIComponent(h), url: `https://www.linkedin.com/company/${h}/` } : null }
    case 'facebook': {
      const id = pick(/facebook\.com\/(?:profile\.php\?(?:[^#]*&)?id=|people\/[^/]+\/)(\d{6,})/i) || pick(/^(\d{6,})$/)
      if (id) return { handle: id, url: `https://www.facebook.com/profile.php?id=${id}` }
      const h = pick(/facebook\.com\/(?:pg\/)?([A-Za-z0-9.\-_]{2,100})/i) || pick(/^@?([A-Za-z0-9.\-_]{2,100})$/)
      return h && !/^(profile\.php|groups|watch|share)$/i.test(h) ? { handle: h, url: `https://www.facebook.com/${h}` } : null
    }
    case 'telegram': { const h = pick(/t\.me\/(?:s\/)?([A-Za-z0-9_]{4,64})/i) || pick(/^@?([A-Za-z0-9_]{4,64})$/); return h ? { handle: h, url: `https://t.me/${h}` } : null }
    case 'whatsapp': { const h = pick(/whatsapp\.com\/channel\/([A-Za-z0-9]{10,40})/i) || pick(/^([A-Za-z0-9]{20,40})$/); return h ? { handle: h, url: `https://www.whatsapp.com/channel/${h}` } : null }
    case 'threads': { const h = pick(/threads\.(?:net|com)\/@([A-Za-z0-9._]{1,30})/i) || pick(/^@?([A-Za-z0-9._]{1,30})$/); return h ? { handle: h.toLowerCase(), url: `https://www.threads.net/@${h.toLowerCase()}` } : null }
    case 'manual': { const h = s.slice(0, 80); return h ? { handle: h, url: /^https?:\/\//i.test(h) ? h : '' } : null }
    default: return null
  }
}

// ---------- Apify ----------
const ACTORS: Record<string, Row> = {
  x: { actor: 'apidojo~tweet-scraper', input: { twitterHandles: ['{handle}'], maxItems: 10, sort: 'Latest' } },
  linkedin: { actor: 'apimaestro~linkedin-profile-posts', input: { username: '{handle}', page_number: 1, limit: 10 }, profileActor: 'apimaestro~linkedin-profile-detail', profileInput: { username: '{handle}' } },
  linkedin_company: {
    actor: 'apimaestro~linkedin-company-posts', input: { company_name: '{handle}', page_number: 1, limit: 10 },
    profileActor: 'apimaestro~linkedin-company-detail', profileInput: { identifier: '{handle}' },
  },
  facebook: { actor: 'apify~facebook-posts-scraper', input: { startUrls: [{ url: '{url}' }], resultsLimit: 10 }, profileActor: 'apify~facebook-pages-scraper', profileInput: { startUrls: [{ url: '{url}' }] } },
  threads: { actor: 'apify~threads-profile-api-scraper', input: { usernames: ['{handle}'] } },
}
type Acc = { id: string; tenant_id: string; platform: string; handle: string; url: string | null }
const fill = (v: unknown, a: Acc): unknown =>
  typeof v === 'string'
    ? v.replace(/\{handle\}/g, a.handle).replace(/\{url\}/g, a.url || '')
    : Array.isArray(v) ? v.map((x) => fill(x, a)) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v as Row).map(([k, x]) => [k, fill(x, a)])) : v
async function apify(c: Cfg, actor: string, input: unknown, sec = 110): Promise<Row[]> {
  if (!c.apify_on) throw new Stop('Apify is switched off for this workspace.')
  if (!c.apify_token) throw new Stop('Apify is not connected (System Connections → Apify).')
  let r: Response
  try {
    r = await fetch(`https://api.apify.com/v2/acts/${actor}/run-sync-get-dataset-items?clean=true&timeout=${sec - 10}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${c.apify_token}` }, body: JSON.stringify(input), signal: AbortSignal.timeout((sec + 10) * 1000),
    })
  } catch (e) {
    throw new Error(`Could not reach Apify (${(e as Error).name === 'TimeoutError' ? 'timeout' : (e as Error).message}).`)
  }
  const text = await r.text()
  let j: unknown = null
  try { j = JSON.parse(text) } catch { /* not json */ }
  if (!r.ok) {
    const m = (j as { error?: { message?: string } } | null)?.error?.message || ''
    if (r.status === 401) throw new Stop('Apify token is not valid.')
    if (r.status === 402 || r.status === 403 || /credit|limit|usage|invoice/i.test(m)) throw new Stop(`Apify account is out of credit or blocked. ${m}`)
    throw new Error(`Apify error ${r.status}${m ? ': ' + m : ''}`)
  }
  return Array.isArray(j) ? (j as Row[]) : []
}

// ---------- fetchers ----------
async function graph(path: string, token: string): Promise<Row> {
  const r = await fetch(`${GRAPH}/${path}${token ? `${path.includes('?') ? '&' : '?'}access_token=${encodeURIComponent(token)}` : ''}`, { signal: AbortSignal.timeout(30000) })
  const j = (await r.json().catch(() => ({}))) as Row
  const err = j.error as { message?: string; code?: number } | undefined
  if (!r.ok || err) { const e = new Error(err?.message || `Meta error ${r.status}`) as Error & { code?: number }; e.code = err?.code; throw e }
  return j
}
// one Instagram account through Meta's Graph API: `viewer` is an Instagram business account id with its token.
// handle = null: the viewer's own account (exact numbers); a handle: another business / creator account (Business Discovery)
async function igGraph(viewer: string, token: string, handle: string | null, since: number): Promise<Read | null> {
  const fields = 'username,name,biography,profile_picture_url,followers_count,follows_count,media_count'
  const media = 'id,caption,like_count,comments_count,view_count,timestamp,permalink,media_type,media_product_type'
  const wrap = (inner: string) => handle ? `${encodeURIComponent(viewer)}?fields=business_discovery.username(${handle}){${inner}}` : `${encodeURIComponent(viewer)}?fields=${inner}`
  const pick = (j: Row) => (handle ? (j.business_discovery as Row | undefined) : j)
  const b = pick(await graph(wrap(`${fields},media.limit(24){${media}}`), token))
  if (!b || b.followers_count == null) return null
  const media0 = (((b.media as Row | undefined)?.data as Row[] | undefined) ?? [])
  // deeper read: next pages of posts until older than `since` (at most 6 pages)
  let after = String((((b.media as Row | undefined)?.paging as Row | undefined)?.cursors as Row | undefined)?.after || '')
  for (let i = 0; since && after && i < 6 && media0.length && tsOf(media0[media0.length - 1].timestamp) > since; i++) {
    try {
      const m = pick(await graph(wrap(`media.after(${after}).limit(50){${media}}`), token))?.media as Row | undefined
      const d = ((m?.data as Row[] | undefined) ?? [])
      if (!d.length) break
      media0.push(...d)
      after = String(((m?.paging as Row | undefined)?.cursors as Row | undefined)?.after || '')
    } catch { break }
  }
  const posts = media0.map((m) => {
    const sc = (String(m.permalink || '').match(/\/(?:reels?|p)\/([A-Za-z0-9_-]+)/) || [])[1] || String(m.id)
    return { key: sc, url: String(m.permalink || ''), text: String(m.caption || '').replace(/\s+/g, ' ').slice(0, 600), at: tsOf(m.timestamp), views: num(m.view_count), likes: num(m.like_count), comments: num(m.comments_count), shares: null }
  })
  return {
    followers: num(b.followers_count), following: num(b.follows_count), posts: num(b.media_count), source: handle ? 'meta' : 'meta-connected',
    profile: { name: b.name || '', pic: b.profile_picture_url || '', bio: String(b.biography || '').slice(0, 300) }, posts_list: posts,
  }
}
async function fetchInstagram(db: Db, c: Cfg, a: Acc, since = 0): Promise<Read> {
  // 1. Instagram accounts linked to the workspace's connected Facebook pages (Connect Facebook)
  const { data: conns } = await db.from('social_fb_pages').select('ig_id, ig_username, secret_id').eq('tenant_id', a.tenant_id).eq('status', 'active').not('ig_id', 'is', null)
  const list = (conns ?? []) as { ig_id: string; ig_username: string | null; secret_id: string | null }[]
  const own = list.find((x) => (x.ig_username || '').toLowerCase() === a.handle.toLowerCase())
  if (own) {
    const tok = await secretGet(db, own.secret_id)
    if (tok) { try { const r = await igGraph(own.ig_id, tok, null, since); if (r) return r } catch { /* other ways below */ } }
  }
  // 2. any other business / creator account: Business Discovery through a connected Instagram account
  for (const v of list.filter((x) => x !== own).slice(0, 2)) {
    const tok = await secretGet(db, v.secret_id)
    if (!tok) continue
    try { const r = await igGraph(v.ig_id, tok, a.handle, since); if (r) return r } catch { /* next */ }
  }
  // 3. a Meta token typed in System Connections (older setup)
  if (c.meta_ig_token && c.meta_ig_user_id) {
    try {
      const r = await igGraph(c.meta_ig_user_id, c.meta_ig_token, a.handle, since)
      if (r) return r
    } catch (e) {
      if ((e as { code?: number }).code === 190 && !list.length) throw new Stop('The Meta (Instagram) token has expired or is not valid. Connect Facebook again on the Instagram page.')
      // personal account or Meta's limit: Apify below
    }
  }
  let items: Row[]
  try { items = await apify(c, c.apify_profile_actor, { usernames: [a.handle] }) } catch (e) {
    if (e instanceof Stop || !c.apify_profile_actor_backup) throw new Stop(`Meta could not read this Instagram account (personal account, or no Meta token) and Apify failed: ${(e as Error).message}`)
    items = await apify(c, c.apify_profile_actor_backup, { usernames: [a.handle] })
  }
  const it = items.find((x) => String(x.username || '').toLowerCase() === a.handle) || items[0]
  if (!it || it.error || it.errorCode || it.ok === false || !it.username) throw new Stop('Instagram account not found or private.')
  return {
    followers: num(it.followersCount ?? it.followers), following: num(it.followsCount ?? it.following), posts: num(it.postsCount ?? it.posts), source: 'apify',
    profile: { name: String(it.fullName || it.full_name || ''), pic: String(it.profilePicUrlHD || it.profilePicUrl || ''), bio: String(it.biography || '').slice(0, 300) },
    posts_list: ((it.latestPosts as Row[] | undefined) ?? [])
      .map((x) => ({ ...(normPost(x) as Post), key: String(x.shortCode || x.id || ''), url: String(x.url || ''), views: num(x.videoViewCount ?? x.videoPlayCount), likes: num(x.likesCount), comments: num(x.commentsCount), at: tsOf(x.timestamp) }))
      .filter((x) => x.key),
  }
}
async function yt(c: Cfg, q: string) {
  if (!c.youtube_api_key) throw new Stop('YouTube API key is not set (BizDock: admin.bizdock.in → System Connections → Google app).')
  const r = await fetch(`https://www.googleapis.com/youtube/v3/${q}${q.includes('?') ? '&' : '?'}key=${encodeURIComponent(c.youtube_api_key)}`, { signal: AbortSignal.timeout(30000) })
  const j = (await r.json().catch(() => ({}))) as Row
  if (!r.ok) {
    const m = (j.error as { message?: string } | undefined)?.message || `HTTP ${r.status}`
    if (r.status === 403 && /quota/i.test(m)) throw new Stop('YouTube daily quota is used up. It resets at midnight Pacific time.')
    throw new Error(`YouTube error: ${m}`)
  }
  return j
}
async function ytChannel(c: Cfg, input: string) {
  const p = parseYt(input)
  if (!p) throw new Stop('That does not look like a YouTube channel link or @handle.')
  const d = await yt(c, `channels?part=snippet,statistics,contentDetails&${p.id ? `id=${p.id}` : `forHandle=${encodeURIComponent(p.handle!)}`}`)
  const ch = ((d.items as Row[] | undefined) ?? [])[0]
  if (!ch) throw new Stop('No YouTube channel found for that link / handle.')
  const sn = (ch.snippet ?? {}) as Row
  const st = (ch.statistics ?? {}) as Row
  const th = (sn.thumbnails ?? {}) as Record<string, { url?: string }>
  return {
    channel_id: String(ch.id), title: String(sn.title || ''), thumb: th.medium?.url || th.default?.url || '',
    subscribers: num(st.subscriberCount), videos: num(st.videoCount), views: num(st.viewCount),
    uploads: String(((ch.contentDetails as Row | undefined)?.relatedPlaylists as Row | undefined)?.uploads || ''),
  }
}
async function googleToken(c: Cfg, refresh: string) {
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: c.google_client_id, client_secret: c.google_client_secret, grant_type: 'refresh_token', refresh_token: refresh }),
    signal: AbortSignal.timeout(30000),
  })
  const d = (await r.json().catch(() => ({}))) as Row
  if (!r.ok || !d.access_token) throw new Error(`Google login: ${d.error_description || d.error || r.status}`)
  return String(d.access_token)
}
// YouTube's public API rounds subscribers (1,10,488 → 1,10,000). A channel connected with "Connect YouTube" gives the exact
// count: lifetime subscribersGained − subscribersLost from YouTube Analytics.
async function exactSubs(db: Db, c: Cfg, tenant: string, channelId: string): Promise<number | null> {
  const { data } = await db.from('social_yt_channels').select('secret_id').eq('tenant_id', tenant).eq('channel_id', channelId).eq('status', 'active').maybeSingle()
  const refresh = await secretGet(db, (data as { secret_id?: string } | null)?.secret_id)
  if (!refresh || !c.google_client_id || !c.google_client_secret) return null
  try {
    const token = await googleToken(c, refresh)
    const q = new URLSearchParams({ ids: 'channel==MINE', startDate: '2005-01-01', endDate: istDay(), metrics: 'subscribersGained,subscribersLost' })
    const r = await fetch(`https://youtubeanalytics.googleapis.com/v2/reports?${q}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30000) })
    const j = (await r.json().catch(() => ({}))) as Row
    const row = ((j.rows as unknown[][] | undefined) ?? [])[0]
    if (!r.ok || !row) return null
    const n = Number(row[0]) - Number(row[1])
    return Number.isFinite(n) && n >= 0 ? n : null
  } catch {
    return null
  }
}
async function fetchYouTube(db: Db, c: Cfg, a: Acc, since = 0): Promise<Read> {
  const ch = await ytChannel(c, a.handle)
  let posts: Post[] = []
  if (ch.uploads) {
    // normally the latest 15 videos; a deeper read pages back until older than `since` (at most 6 pages of 50)
    const items: Row[] = []
    let pageToken = ''
    for (let i = 0; i < (since ? 6 : 1); i++) {
      const pl = await yt(c, `playlistItems?part=contentDetails&maxResults=${since ? 50 : 15}&playlistId=${encodeURIComponent(ch.uploads)}${pageToken ? `&pageToken=${pageToken}` : ''}`)
      const got = (pl.items as Row[] | undefined) ?? []
      items.push(...got)
      pageToken = String(pl.nextPageToken || '')
      const last = got[got.length - 1]
      if (!pageToken || !got.length || tsOf((last?.contentDetails as Row | undefined)?.videoPublishedAt) < since) break
    }
    const ids = items.map((x) => (x.contentDetails as Row | undefined)?.videoId).filter(Boolean)
    const vids: Row[] = []
    for (let i = 0; i < ids.length; i += 50) {
      const v = await yt(c, `videos?part=snippet,statistics&id=${ids.slice(i, i + 50).join(',')}`)
      vids.push(...((v.items as Row[] | undefined) ?? []))
    }
    if (vids.length) {
      posts = vids.map((x) => {
        const sn = (x.snippet ?? {}) as Row
        const st = (x.statistics ?? {}) as Row
        return { key: String(x.id), url: `https://www.youtube.com/watch?v=${x.id}`, text: String(sn.title || '').slice(0, 300), at: tsOf(sn.publishedAt), views: num(st.viewCount), likes: num(st.likeCount), comments: num(st.commentCount), shares: null }
      })
    }
  }
  const exact = await exactSubs(db, c, a.tenant_id, ch.channel_id)
  return {
    followers: exact ?? ch.subscribers, posts: ch.videos, views: ch.views, source: exact != null ? 'youtube-analytics' : 'youtube',
    extra: exact != null ? { public_rounded: ch.subscribers, channel_id: ch.channel_id } : { rounded: true, channel_id: ch.channel_id },
    profile: { name: ch.title, pic: ch.thumb, bio: '' }, posts_list: posts,
  }
}
async function fetchTelegram(a: Acc, since = 0): Promise<Read> {
  const html = await getHtml(`https://t.me/s/${encodeURIComponent(a.handle)}`)
  if (!/tgme_channel_info|tgme_widget_message/.test(html)) throw new Stop('This Telegram channel is private or has no public preview.')
  const counters: Record<string, number | null> = {}
  for (const m of html.matchAll(/<span class="counter_value">([^<]+)<\/span>\s*<span class="counter_type">([^<]+)<\/span>/g)) counters[m[2].trim().toLowerCase()] = num(m[1])
  const followers = counters.subscribers ?? counters.subscriber ?? counters.members ?? num((html.match(/([\d.,]+\s*[KMB]?)\s+subscribers/i) || [])[1])
  const posts: Post[] = []
  // deeper read: older pages (?before=<oldest post number>) until older than `since` (at most 15 pages)
  let pages = [html]
  if (since) {
    let page = html
    for (let i = 0; i < 15; i++) {
      const nums = [...page.matchAll(/data-post="[^"\/]+\/(\d+)"/g)].map((m) => Number(m[1]))
      const times = [...page.matchAll(/<time[^>]+datetime="([^"]+)"/g)].map((m) => tsOf(m[1])).filter(Boolean)
      if (!nums.length || (times.length && Math.min(...times) < since)) break
      try { page = await getHtml(`https://t.me/s/${encodeURIComponent(a.handle)}?before=${Math.min(...nums)}`) } catch { break }
      pages = [page, ...pages]
    }
  }
  for (const block of pages.join('').split('tgme_widget_message_wrap').slice(1)) {
    const id = (block.match(/data-post="([^"]+)"/) || [])[1]
    if (!id) continue
    const text = decode((block.match(/<div class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/) || [])[1] || '')
    const views = num((block.match(/<span class="tgme_widget_message_views">([^<]+)<\/span>/) || [])[1])
    const at = tsOf((block.match(/<time[^>]+datetime="([^"]+)"/) || [])[1])
    let likes = 0
    for (const r of block.matchAll(/class="tgme_reaction[^"]*"[^>]*>[\s\S]*?<\/i>\s*([\d.,]+[KM]?)/g)) likes += num(r[1]) || 0
    posts.push({ key: id, url: `https://t.me/${id}`, text: text.slice(0, 600), at, views, likes: likes || null, comments: null, shares: null })
  }
  return {
    followers, posts: null, source: 'telegram',
    profile: { name: meta(html, 'og:title'), pic: meta(html, 'og:image'), bio: meta(html, 'og:description').slice(0, 300) },
    extra: { photos: counters.photos ?? null, videos: counters.videos ?? null, links: counters.links ?? null },
    posts_list: since ? [...new Map(posts.map((x) => [x.key, x])).values()].reverse() : posts.reverse().slice(0, 20),
  }
}
async function fetchWhatsApp(a: Acc): Promise<Read> {
  const html = await getHtml(`https://www.whatsapp.com/channel/${a.handle}`)
  const text = decode(html.replace(/&#x2022;|&bull;|&#8226;/g, '•'))
  const followers = num((text.match(/Channel\s*[•·]\s*([\d.,]+\s*[KMB]?)\s*followers?/i) || [])[1])
  if (followers == null) throw new Stop('Could not read the follower count from this WhatsApp channel page.')
  return { followers, source: 'whatsapp', profile: { name: meta(html, 'og:title'), pic: meta(html, 'og:image'), bio: meta(html, 'og:description').slice(0, 300) }, posts_list: [] }
}
// a deeper read (last N days of posts): more items from the posts actor
const deeper = (input: unknown): unknown => {
  if (!input || typeof input !== 'object') return input
  const o = { ...(input as Row) }
  for (const k of ['maxItems', 'limit', 'resultsLimit']) if (typeof o[k] === 'number') o[k] = Math.max(Number(o[k]), 50)
  return o
}
async function fetchApify(c: Cfg, a: Acc, since = 0): Promise<Read> {
  const conf = ({ ...ACTORS, ...c.actors } as Record<string, Row>)[a.platform]
  if (!conf?.actor) throw new Stop('No Apify actor is set for this platform.')
  // posts and profile at the same time (the edge call has about 150 seconds)
  const [lr, pr] = await Promise.allSettled([
    apify(c, String(conf.actor), since ? deeper(fill(conf.input, a)) : fill(conf.input, a)),
    conf.profileActor ? apify(c, String(conf.profileActor), fill(conf.profileInput, a)) : Promise.resolve([] as Row[]),
  ])
  if (lr.status === 'rejected' && lr.reason instanceof Stop) throw lr.reason
  const list = lr.status === 'fulfilled' ? lr.value.filter((x) => x && typeof x === 'object' && !x.error && !x.noResults) : []
  const prof = pr.status === 'fulfilled' ? (pr.value[0] ?? null) : null
  const src = (prof || list[0] || {}) as Row
  const followers = findNum(prof || {}, FOLLOW_KEYS) ?? findNum(list[0] || {}, FOLLOW_KEYS)
  if (!list.length && followers == null) throw new Stop(lr.status === 'rejected' ? `Apify failed: ${(lr.reason as Error).message}` : 'Apify returned nothing for this account (wrong link, private, or the actor changed).')
  const pageLikes = a.platform === 'facebook' ? findNum(prof || {}, ['likes', 'likesCount', 'pageLikes']) : null
  return {
    followers, following: findNum(src, FOLLOWING_KEYS), posts: findNum(src, POSTS_KEYS), source: 'apify',
    profile: {
      name: findStr(src, ['name', 'title', 'fullName', 'full_name', 'author.name', 'basic_info.fullname', 'user.name', 'pageName']) || [findStr(src, ['author.first_name']), findStr(src, ['author.last_name'])].filter(Boolean).join(' '),
      // a Facebook page read by Apify gives a photo page, not the image: the page's own public picture instead
      pic: picOf(prof) || picOf(list[0]) || (a.platform === 'facebook' ? `https://graph.facebook.com/${encodeURIComponent(a.handle)}/picture?type=large` : ''),
      bio: findStr(src, ['description', 'bio', 'headline', 'author.description', 'basic_info.headline', 'intro', 'about']).slice(0, 300),
    },
    extra: pageLikes != null ? { page_likes: pageLikes } : null,
    posts_list: list.map(normPost).filter(Boolean).slice(0, since ? 200 : 20) as Post[],
  }
}
async function pageToken(userToken: string, pageId: string): Promise<Row | null> {
  let url = 'me/accounts?fields=id,name,username,access_token&limit=100'
  for (let i = 0; i < 5 && url; i++) {
    const j = await graph(url, userToken)
    const hit = ((j.data as Row[] | undefined) ?? []).find((p) => p.id === pageId || String(p.username || '').toLowerCase() === pageId.toLowerCase())
    if (hit) return hit
    const next = (j.paging as Row | undefined)?.next as string | undefined
    url = next ? next.replace(/^https:\/\/graph\.facebook\.com\/v[\d.]+\//, '').replace(/[?&]access_token=[^&]+/, '') : ''
  }
  return null
}
async function fetchFacebook(db: Db, c: Cfg, a: Acc, since = 0): Promise<Read> {
  const { data: conn } = await db.from('social_fb_pages').select('page_id, secret_id').eq('tenant_id', a.tenant_id).eq('status', 'active').or(`page_id.eq.${a.handle},username.ilike.${a.handle}`).limit(1).maybeSingle()
  const connTok = await secretGet(db, (conn as { secret_id?: string } | null)?.secret_id)
  const userToken = connTok || c.meta_ig_token
  let metaErr = ''
  if (userToken) {
    try {
      const pg = connTok ? { id: (conn as { page_id: string }).page_id, access_token: connTok } : await pageToken(userToken, a.handle).catch(() => null)
      const token = String(pg?.access_token || userToken)
      const id = String(pg?.id || a.handle)
      const p = await graph(`${encodeURIComponent(id)}?fields=name,username,followers_count,fan_count,about,picture.type(large){url}`, token)
      const base = `${encodeURIComponent(id)}/posts?fields=id,message,created_time,permalink_url,shares,reactions.summary(total_count).limit(0),comments.summary(total_count).limit(0)`
      const viewsOf = (x: Row) => {
        const ins = (((x.insights as Row | undefined)?.data as Row[] | undefined) ?? [])
        const m = ins.find((d) => d.name === 'post_media_view') || ins[0]
        return m ? num(((m.values as Row[] | undefined) ?? [])[0]?.value) : null
      }
      let f: Row | null = null
      let viewsErr = ''
      try { f = await graph(`${base},insights.metric(post_media_view){name,values}&limit=${since ? 50 : 15}${since ? `&since=${Math.floor(since)}` : ''}`, token) } catch (e) { viewsErr = `expand: ${(e as Error).message}`; f = null }
      if (!f) { try { f = await graph(`${base}&limit=${since ? 50 : 15}${since ? `&since=${Math.floor(since)}` : ''}`, token) } catch { f = null } }
      const posts: Post[] = ((f?.data as Row[] | undefined) ?? []).map((x) => ({
        key: String(x.id), url: String(x.permalink_url || ''), text: String(x.message || '').replace(/\s+/g, ' ').slice(0, 600), at: tsOf(x.created_time), views: viewsOf(x),
        likes: num(((x.reactions as Row | undefined)?.summary as Row | undefined)?.total_count), comments: num(((x.comments as Row | undefined)?.summary as Row | undefined)?.total_count),
        shares: num((x.shares as Row | undefined)?.count) ?? 0,
      }))
      if (posts.length && posts.every((x) => x.views == null)) {
        await Promise.all(posts.map(async (x) => {
          for (const metric of ['post_media_view', 'post_total_media_view_unique', 'post_video_views']) {
            try {
              const r = await graph(`${encodeURIComponent(x.key)}/insights?metric=${metric}`, token)
              const v = num((((r.data as Row[] | undefined) ?? [])[0]?.values as Row[] | undefined)?.[0]?.value)
              if (v != null) { x.views = v; return }
            } catch (e) { if (!viewsErr.includes(metric)) viewsErr += ` | ${metric}: ${String((e as Error).message).slice(0, 120)}` }
          }
        }))
      }
      if (posts.some((x) => x.views != null)) viewsErr = ''
      return {
        followers: num(p.followers_count) ?? num(p.fan_count), source: connTok ? 'meta-page' : 'meta',
        profile: { name: p.name || '', pic: (((p.picture as Row | undefined)?.data as Row | undefined)?.url as string) || '', bio: String(p.about || '').slice(0, 300) },
        extra: { ...(p.fan_count != null ? { page_likes: num(p.fan_count) } : {}), ...(viewsErr ? { views_error: viewsErr.slice(0, 400) } : {}) }, posts_list: posts,
      }
    } catch (e) { metaErr = (e as Error).message }
  }
  // free: the public page's own preview text ("164,838 followers · 2,639 talking about this")
  try {
    const html = await getHtml(a.url || `https://www.facebook.com/${a.handle}`)
    const desc = meta(html, 'og:description') || meta(html, 'description')
    const followers = num((desc.match(/([\d.,]+\s*[KMB]?)\s*followers/i) || [])[1])
    if (followers != null) {
      return {
        followers, source: 'facebook-page', posts_list: [],
        profile: { name: meta(html, 'og:title').replace(/\s*\|\s*Facebook$/i, ''), pic: meta(html, 'og:image'), bio: desc.replace(/^[^.]*\.\s*[\d.,]+\s*[KMB]?\s*followers[^.]*\.\s*/i, '').slice(0, 300) },
        extra: { talking_about: num((desc.match(/([\d.,]+\s*[KMB]?)\s*talking about this/i) || [])[1]), page_likes: num((desc.match(/([\d.,]+\s*[KMB]?)\s*likes/i) || [])[1]) },
      }
    }
  } catch { /* Apify below */ }
  try { return await fetchApify(c, a, since) } catch (e) {
    throw new Stop(`Meta could not read this Facebook page${metaErr ? ` (${metaErr.slice(0, 140)})` : ''} and Apify also failed (${String((e as Error).message).slice(0, 140)}). Connect the page with "Connect Facebook", or fix Apify.`)
  }
}
async function readAccount(db: Db, c: Cfg, a: Acc, since = 0): Promise<Read> {
  switch (a.platform) {
    case 'instagram': return fetchInstagram(db, c, a, since)
    case 'youtube': return fetchYouTube(db, c, a, since)
    case 'telegram': return fetchTelegram(a, since)
    case 'whatsapp': return fetchWhatsApp(a)
    case 'facebook': return fetchFacebook(db, c, a, since)
    case 'x': case 'linkedin': case 'linkedin_company': case 'threads': return fetchApify(c, a, since)
    case 'manual': throw new Stop('This account’s numbers are typed in (Add a reading).')
    default: throw new Stop('This platform is not supported.')
  }
}

// ---------- one reading: today's row + the recent posts ----------
const avg = (arr: number[]) => (arr.length ? Math.round(arr.reduce((s, x) => s + x, 0) / arr.length) : null)
async function sync(db: Db, id: string, days = 0) {
  const since = days > 0 ? Date.now() / 1000 - Math.min(30, days) * 86400 : 0
  const { data } = await db.from('social_accounts').select('id, tenant_id, platform, handle, url, archived_at').eq('id', id).maybeSingle()
  const a = data as (Acc & { archived_at: string | null }) | null
  if (!a || a.archived_at) return { skipped: true }
  await db.from('social_accounts').update({ status: 'running', queued_at: new Date().toISOString() }).eq('id', a.id)
  try {
    const c = await cfgOf(db, a.tenant_id)
    // fetched text can hold half an emoji (cut by .slice) or a null character, which the database refuses as JSON
    const d = clean(await readAccount(db, c, a, since))
    // a deeper read keeps the posts of the last N days (and any without a date)
    // one row per post (a source can list the same post twice)
    const posts = [...new Map((d.posts_list || []).filter((p) => p && p.key && (!since || !p.at || p.at >= since)).map((p) => [String(p.key).slice(0, 200), p] as const)).values()]
    const now = Date.now() / 1000
    const recent = posts.filter((p) => !p.at || p.at > now - 60 * 86400).slice(0, 12)
    const vs = recent.map((p) => p.views).filter((x): x is number => x != null && x >= 0)
    const ls = recent.map((p) => p.likes).filter((x): x is number => x != null && x >= 0)
    const cs = recent.map((p) => p.comments).filter((x): x is number => x != null && x >= 0)
    const engs = recent.map((p) => (p.likes || 0) + (p.comments || 0) + (p.shares || 0))
    const eng = d.followers && d.followers > 0 && recent.length ? Math.round(((avg(engs) ?? 0) / d.followers) * 10000) / 100 : null
    const posts7 = posts.filter((p) => p.at && p.at > now - 7 * 86400).length
    const { error: se } = await db.from('social_snaps').upsert({
      tenant_id: a.tenant_id, account_id: a.id, day: istDay(), followers: d.followers ?? null, following: d.following ?? null, posts: d.posts ?? null, views: d.views ?? null,
      avg_views: avg(vs), avg_likes: avg(ls), avg_comments: avg(cs), eng_rate: eng, posts_7d: posts.length ? posts7 : null, extra: d.extra ?? null, manual: false,
    }, { onConflict: 'account_id,day' })
    if (se) throw new Error(se.message)
    if (posts.length) {
      const keys = posts.map((p) => String(p.key).slice(0, 200))
      const { data: old } = await db.from('social_posts').select('post_key, first_views, posted_at').eq('account_id', a.id).in('post_key', keys)
      const was = new Map(((old ?? []) as { post_key: string; first_views: number | null; posted_at: string | null }[]).map((o) => [o.post_key, o]))
      const rows = posts.map((p) => {
        const k = String(p.key).slice(0, 200)
        const o = was.get(k)
        return {
          tenant_id: a.tenant_id, account_id: a.id, post_key: k, url: p.url || null, text: p.text || null,
          posted_at: p.at ? new Date(p.at * 1000).toISOString() : (o?.posted_at ?? null),
          views: p.views ?? null, likes: p.likes ?? null, comments: p.comments ?? null, shares: p.shares ?? null,
          first_views: o ? o.first_views : (p.views ?? null), updated_at: new Date().toISOString(),
        }
      })
      const { error: pe } = await db.from('social_posts').upsert(rows, { onConflict: 'account_id,post_key' })
      if (pe) throw new Error(pe.message)
    }
    await db.from('social_accounts').update({ status: 'ok', error: null, synced_at: new Date().toISOString(), profile: d.profile || {}, source: d.source || null }).eq('id', a.id)
    return { id: a.id, followers: d.followers ?? null, posts: posts.length }
  } catch (e) {
    const msg = String((e as Error).message || e).slice(0, 300)
    await db.from('social_accounts').update({ status: 'error', error: msg, synced_at: new Date().toISOString() }).eq('id', a.id)
    return { id: a.id, error: msg }
  }
}

// ---------- Connect YouTube (Google login, read-only) ----------
const YT_SCOPES = ['https://www.googleapis.com/auth/youtube.readonly', 'https://www.googleapis.com/auth/yt-analytics.readonly']
const FB_SCOPES = ['pages_show_list', 'pages_read_engagement', 'pages_read_user_content', 'read_insights', 'business_management', 'instagram_basic', 'instagram_manage_insights']
// where the login sends the person back: the live app (https), or the app running on this computer while testing (http://localhost)
const goodBack = (back: string) => (/^https:\/\/[^\s"'<>]+$/.test(back) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/[^\s"'<>]*$/.test(back)) && back.length <= 500
const randomHex = (n: number) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, '0')).join('')

async function connectUrl(db: Db, tenant: string, kind: 'youtube' | 'facebook', memberId: string | null, back: string, linkId: string | null) {
  const c = await cfgOf(db, tenant)
  if (!goodBack(back)) throw new Stop('Bad return address.')
  const state = randomHex(24)
  if (kind === 'youtube') {
    if (!c.google_client_id || !c.google_client_secret) throw new Stop('Google sign-in is not set up yet (BizDock: admin.bizdock.in → System Connections → Google app).')
    await db.from('social_oauth_states').insert({ state, tenant_id: tenant, kind, member_id: memberId, link_id: linkId, return_to: back })
    return `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
      client_id: c.google_client_id, redirect_uri: c.google_cb, response_type: 'code', scope: YT_SCOPES.join(' '), access_type: 'offline',
      prompt: 'consent select_account', include_granted_scopes: 'false', state,
    })}`
  }
  if (!c.fb_app_id || !c.fb_app_secret) throw new Stop('Facebook connect is not set up yet (BizDock: admin.bizdock.in → System Connections → Meta app).')
  await db.from('social_oauth_states').insert({ state, tenant_id: tenant, kind, member_id: memberId, link_id: linkId, return_to: back })
  return `https://www.facebook.com/v23.0/dialog/oauth?${new URLSearchParams({
    client_id: c.fb_app_id, redirect_uri: c.fb_cb, state, response_type: 'code',
    ...(c.fb_config_id ? { config_id: c.fb_config_id, override_default_response_type: 'true' } : { scope: FB_SCOPES.join(',') }),
  })}`
}
async function takeState(db: Db, state: string) {
  if (!state) return null
  const { data } = await db.from('social_oauth_states').select('*').eq('state', state).maybeSingle()
  const row = data as { state: string; tenant_id: string; kind: string; member_id: string | null; link_id: string | null; return_to: string; created_at: string } | null
  if (!row) return null
  // used once: kept, but marked as used by moving its time back (no delete)
  await db.from('social_oauth_states').update({ created_at: '2000-01-01T00:00:00Z' }).eq('state', state)
  if (Date.parse(row.created_at) < Date.now() - 30 * 60_000) return null
  return row
}
async function linkGrp(db: Db, linkId: string | null) {
  if (!linkId) return null
  const { data } = await db.from('social_links').select('id, grp, uses').eq('id', linkId).maybeSingle()
  const l = data as { id: string; grp: string | null; uses: number } | null
  if (l) await db.from('social_links').update({ uses: (l.uses || 0) + 1, last_used_at: new Date().toISOString() }).eq('id', l.id)
  return l
}
// queue a reading through the database (each account in its own call)
async function queue(db: Db, ids: string[]) {
  for (const id of ids) await db.rpc('social_kick', { p_account: id })
}
const back = (to: string, q: Record<string, string>) => new Response(null, { status: 302, headers: { Location: `${to}${to.includes('?') ? '&' : '?'}${new URLSearchParams(q)}` } })
const page = (title: string, text: string) =>
  new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><body style="font-family:system-ui;padding:32px;max-width:520px;margin:auto"><h2>${title}</h2><p>${String(text).replace(/[<>]/g, '')}</p><p>Close this tab and go back.</p></body>`, {
    status: 400, headers: { 'Content-Type': 'text/html; charset=utf-8' },
  })

async function googleCallback(db: Db, url: URL) {
  const row = await takeState(db, url.searchParams.get('state') || '')
  if (!row) return page('Could not connect', 'This sign-in link has expired or was already used. Click Connect YouTube again.')
  if (url.searchParams.get('error')) return back(row.return_to, { yt: 'error', msg: url.searchParams.get('error') === 'access_denied' ? 'You cancelled the Google sign-in.' : String(url.searchParams.get('error')) })
  try {
    const c = await cfgOf(db, row.tenant_id)
    const r = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: c.google_client_id, client_secret: c.google_client_secret, grant_type: 'authorization_code', code: url.searchParams.get('code') || '', redirect_uri: c.google_cb }),
      signal: AbortSignal.timeout(30000),
    })
    const t = (await r.json().catch(() => ({}))) as Row
    if (!r.ok) throw new Error(`Google login: ${t.error_description || t.error || r.status}`)
    if (!t.refresh_token) return back(row.return_to, { yt: 'error', msg: 'Google did not give a long-term login. Remove this app at myaccount.google.com/permissions and connect again.' })
    const granted = String(t.scope || '')
    if (!YT_SCOPES.every((s) => granted.includes(s))) return back(row.return_to, { yt: 'error', msg: 'Please tick both YouTube boxes on the Google screen and try again.' })
    const cr = await fetch('https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true&maxResults=50', { headers: { Authorization: `Bearer ${t.access_token}` }, signal: AbortSignal.timeout(30000) })
    const d = (await cr.json().catch(() => ({}))) as Row
    const items = (d.items as Row[] | undefined) ?? []
    if (!cr.ok || !items.length) return back(row.return_to, { yt: 'error', msg: 'This Google login has no YouTube channel. On the Google screen pick the channel (Brand account) you want.' })
    const link = await linkGrp(db, row.link_id)
    const names: string[] = []
    const toRead: string[] = []
    for (const ch of items) {
      const sn = (ch.snippet ?? {}) as Row
      const handle = String(sn.customUrl || '')
      const pic = ((sn.thumbnails as Record<string, { url?: string }> | undefined)?.default?.url) || ''
      const { data: old } = await db.from('social_yt_channels').select('id, secret_id').eq('tenant_id', row.tenant_id).eq('channel_id', String(ch.id)).maybeSingle()
      const sid = await secretPut(db, row.tenant_id, 'google_refresh', String(t.refresh_token), (old as { secret_id?: string } | null)?.secret_id)
      if (old) await db.from('social_yt_channels').update({ title: sn.title || '', handle, pic, secret_id: sid, status: 'active' }).eq('id', (old as { id: string }).id)
      else await db.from('social_yt_channels').insert({ tenant_id: row.tenant_id, channel_id: String(ch.id), title: sn.title || '', handle, pic, secret_id: sid })
      // track it (once): matched by @handle or channel id
      const { data: ex } = await db.from('social_accounts').select('id, grp').eq('tenant_id', row.tenant_id).eq('platform', 'youtube').is('archived_at', null)
        .or(`handle.ilike.${handle || '-'},handle.eq.${ch.id}`).limit(1).maybeSingle()
      if (ex) {
        if (link?.grp && !(ex as { grp: string | null }).grp) await db.from('social_accounts').update({ grp: link.grp }).eq('id', (ex as { id: string }).id)
        toRead.push((ex as { id: string }).id)
      } else {
        const { data: na } = await db.from('social_accounts').insert({
          tenant_id: row.tenant_id, platform: 'youtube', handle: handle || String(ch.id), url: handle ? `https://www.youtube.com/${handle}` : `https://www.youtube.com/channel/${ch.id}`,
          label: sn.title || null, mine: !link, grp: link?.grp ?? null, created_by: row.member_id,
        }).select('id').single()
        if (na) toRead.push((na as { id: string }).id)
      }
      names.push(String(sn.title || ch.id))
    }
    await queue(db, toRead)
    return back(row.return_to, { yt: 'connected', name: names.join(', ') })
  } catch (e) {
    return back(row.return_to, { yt: 'error', msg: String((e as Error).message || 'Something went wrong.').slice(0, 200) })
  }
}

async function fbCallback(db: Db, url: URL) {
  const row = await takeState(db, url.searchParams.get('state') || '')
  if (!row) return page('Could not connect', 'This link has expired. Click Connect Facebook again.')
  if (url.searchParams.get('error')) return back(row.return_to, { fb: 'cancelled' })
  try {
    const c = await cfgOf(db, row.tenant_id)
    const t1 = await graph(`oauth/access_token?${new URLSearchParams({ client_id: c.fb_app_id, client_secret: c.fb_app_secret, redirect_uri: c.fb_cb, code: url.searchParams.get('code') || '' })}`, '')
    const t2 = await graph(`oauth/access_token?${new URLSearchParams({ grant_type: 'fb_exchange_token', client_id: c.fb_app_id, client_secret: c.fb_app_secret, fb_exchange_token: String(t1.access_token) })}`, '').catch(() => t1)
    const userTok = String(t2.access_token || t1.access_token)
    const me = await graph('me?fields=name', userTok).catch(() => ({} as Row))
    const pages: Row[] = []
    let next = 'me/accounts?fields=id,name,username,access_token,picture{url},instagram_business_account&limit=100'
    for (let i = 0; i < 10 && next; i++) {
      const j = await graph(next, userTok)
      pages.push(...((j.data as Row[] | undefined) ?? []))
      const n = (j.paging as Row | undefined)?.next as string | undefined
      next = n ? n.replace(/^https:\/\/graph\.facebook\.com\/v[\d.]+\//, '').replace(/[?&]access_token=[^&]+/, '') : ''
    }
    const link = await linkGrp(db, row.link_id)
    let added = 0
    let igs = 0
    const toRead: string[] = []
    for (const p of pages) {
      if (!p.access_token) continue
      const pic = (((p.picture as Row | undefined)?.data as Row | undefined)?.url as string) || null
      const { data: old } = await db.from('social_fb_pages').select('id, secret_id').eq('tenant_id', row.tenant_id).eq('page_id', String(p.id)).maybeSingle()
      const sid = await secretPut(db, row.tenant_id, 'fb_page', String(p.access_token), (old as { secret_id?: string } | null)?.secret_id)
      const vals = { name: p.name || null, username: p.username || null, pic, secret_id: sid, connected_by: (me.name as string) || null, ig_id: ((p.instagram_business_account as Row | undefined)?.id as string) || null, status: 'active' }
      if (old) await db.from('social_fb_pages').update(vals).eq('id', (old as { id: string }).id)
      else await db.from('social_fb_pages').insert({ tenant_id: row.tenant_id, page_id: String(p.id), ...vals })
      // the page's linked Instagram professional account: remembered, and tracked on the Instagram page
      if (vals.ig_id) {
        const ig = await graph(`${vals.ig_id}?fields=username,name`, String(p.access_token)).catch(() => null)
        const u = String(ig?.username || '').toLowerCase()
        if (u) {
          igs++
          await db.from('social_fb_pages').update({ ig_username: u }).eq('tenant_id', row.tenant_id).eq('page_id', String(p.id))
          const { data: exi } = await db.from('social_accounts').select('id, grp').eq('tenant_id', row.tenant_id).eq('platform', 'instagram').is('archived_at', null).ilike('handle', u).limit(1).maybeSingle()
          if (exi) {
            if (link?.grp && !(exi as { grp: string | null }).grp) await db.from('social_accounts').update({ grp: link.grp }).eq('id', (exi as { id: string }).id)
            toRead.push((exi as { id: string }).id)
          } else {
            const { data: ni } = await db.from('social_accounts').insert({
              tenant_id: row.tenant_id, platform: 'instagram', handle: u, url: `https://www.instagram.com/${u}/`,
              label: (ig?.name as string) || null, mine: !link, grp: link?.grp ?? null, created_by: row.member_id,
            }).select('id').single()
            if (ni) { toRead.push((ni as { id: string }).id); added++ }
          }
        }
      }
      const { data: ex } = await db.from('social_accounts').select('id, grp').eq('tenant_id', row.tenant_id).eq('platform', 'facebook').is('archived_at', null)
        .or(`handle.eq.${p.id},handle.ilike.${String(p.username || '-')}`).limit(1).maybeSingle()
      if (ex) {
        if (link?.grp && !(ex as { grp: string | null }).grp) await db.from('social_accounts').update({ grp: link.grp }).eq('id', (ex as { id: string }).id)
        toRead.push((ex as { id: string }).id)
      } else {
        const { data: na } = await db.from('social_accounts').insert({
          tenant_id: row.tenant_id, platform: 'facebook', handle: String(p.id),
          url: p.username ? `https://www.facebook.com/${p.username}` : `https://www.facebook.com/profile.php?id=${p.id}`,
          label: p.name || null, mine: !link, grp: link?.grp ?? null, created_by: row.member_id,
        }).select('id').single()
        if (na) { toRead.push((na as { id: string }).id); added++ }
      }
    }
    await queue(db, toRead)
    return back(row.return_to, { fb: 'ok', pages: String(pages.length), added: String(added), igs: String(igs) })
  } catch (e) {
    return page('Could not connect Facebook', (e as Error).message || 'Something went wrong.')
  }
}

// ---------- the calls ----------
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  const admin = createClient(SUPABASE_URL, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })
  const url = new URL(req.url)
  if (req.method === 'GET') {
    if (url.pathname.endsWith('/google-callback')) return googleCallback(admin, url)
    if (url.pathname.endsWith('/fb-callback')) return fbCallback(admin, url)
    return fail('Use POST', 405)
  }
  let b: Row
  try { b = await req.json() } catch { return fail('Bad request') }
  const action = String(b.action ?? '')
  try {
    // the 5-minute tick (and "read now"): one account each call
    const cronHeader = req.headers.get('x-cron-secret')
    if (cronHeader) {
      const { data: secret } = await admin.rpc('workflow_cron_secret')
      if (!secret || cronHeader !== secret) return fail('Not allowed', 401)
      if (action === 'sync') return json(await sync(admin, String(b.id ?? ''), Number(b.days) || 0))
      return fail('Unknown action')
    }

    // anyone with a share link: connect their own YouTube / Facebook to this workspace
    if (action === 'pub_info' || action === 'pub_connect') {
      const token = String(b.token ?? '')
      const { data } = /^[a-f0-9]{32,64}$/.test(token) ? await admin.from('social_links').select('id, tenant_id, grp, note, expires_at, revoked, created_by, tenants(name)').eq('token', token).maybeSingle() : { data: null }
      const l = data as { id: string; tenant_id: string; grp: string | null; note: string | null; expires_at: string; revoked: boolean; created_by: string | null; tenants: { name: string } | null } | null
      if (!l || l.revoked) return fail('This link is not valid any more. Ask for a new one.', 404)
      if (Date.parse(l.expires_at) < Date.now()) return fail('This link has expired. Ask for a new one.', 410)
      const c = await cfgOf(admin, l.tenant_id)
      if (action === 'pub_info') return json({ company: l.tenants?.name ?? '', grp: l.grp, note: l.note, youtube: !!(c.google_client_id && c.google_client_secret), facebook: !!(c.fb_app_id && c.fb_app_secret) })
      const ret = String(b.return_to ?? '')
      if (!ret.includes(`/connect/${token}`)) return fail('Bad return address.')
      const kind = b.kind === 'facebook' ? 'facebook' : b.kind === 'youtube' ? 'youtube' : null
      if (!kind) return fail('Unknown platform.')
      return json({ url: await connectUrl(admin, l.tenant_id, kind, l.created_by, ret, l.id) })
    }

    // a signed-in team member who can see Reports in this workspace
    const auth = req.headers.get('Authorization') ?? ''
    const asCaller = createClient(SUPABASE_URL, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } })
    const { data: who } = await asCaller.auth.getUser()
    if (!who?.user) return fail('Please sign in again.', 401)
    let tenant = String(b.tenant_id ?? '')
    const accId = String(b.id ?? '')
    if (['update', 'archive', 'refresh', 'manual'].includes(action)) {
      const { data } = await admin.from('social_accounts').select('tenant_id').eq('id', accId).maybeSingle()
      tenant = (data as { tenant_id?: string } | null)?.tenant_id ?? ''
    } else if (action === 'yt_remove' || action === 'fb_remove' || action === 'link_stop') {
      const tbl = action === 'yt_remove' ? 'social_yt_channels' : action === 'fb_remove' ? 'social_fb_pages' : 'social_links'
      const { data } = await admin.from(tbl).select('tenant_id').eq('id', accId).maybeSingle()
      tenant = (data as { tenant_id?: string } | null)?.tenant_id ?? ''
    }
    if (!tenant) return fail('Not found', 404)
    const { data: ok } = await asCaller.rpc('social_can', { p_tenant: tenant })
    if (!ok) return fail('Not allowed', 403)
    const { data: mem } = await admin.from('tenant_members').select('id').eq('tenant_id', tenant).eq('user_id', who.user.id).maybeSingle()
    const memberId = (mem as { id?: string } | null)?.id ?? null
    const str = (v: unknown, n: number) => String(v ?? '').trim().slice(0, n)

    if (action === 'add') {
      const platform = String(b.platform ?? '')
      if (!PLATFORMS[platform]) return fail('Pick a platform.')
      const h = cleanHandle(platform, String(b.handle ?? ''))
      if (!h) return fail(`That does not look right for ${PLATFORMS[platform].label}. Example: ${PLATFORMS[platform].hint}`)
      const { data: same } = await admin.from('social_accounts').select('id, label, handle').eq('tenant_id', tenant).eq('platform', platform).is('archived_at', null)
      const list = (same ?? []) as { id: string; label: string | null; handle: string }[]
      const norm = (s: string) => s.replace(/^@/, '').toLowerCase()
      const dup = list.find((o) => norm(o.handle) === norm(h.handle))
      if (dup) return fail(`Already tracked: ${dup.label || dup.handle}.`)
      if (platform === 'youtube' && list.length) {
        const c = await cfgOf(admin, tenant)
        const idOf = async (hd: string) => (await ytChannel(c, hd).catch(() => null))?.channel_id || null
        const newId = await idOf(h.handle)
        if (newId) for (const o of list) if (o.handle === newId || (await idOf(o.handle)) === newId) return fail(`Already tracked: ${o.label || o.handle} (same YouTube channel).`)
      }
      const label = str(b.label, 80) || (platform === 'manual' ? h.handle : '')
      const { data: na, error } = await admin.from('social_accounts').insert({
        tenant_id: tenant, platform, handle: h.handle, url: h.url || null, label: label || null, grp: str(b.grp, 60) || null,
        mine: b.mine === false ? false : true, created_by: memberId, status: platform === 'manual' ? 'ok' : 'new',
      }).select('id').single()
      if (error) return fail(error.message.includes('social_accounts_handle') ? 'Already tracked.' : error.message)
      const id = (na as { id: string }).id
      if (platform !== 'manual') await queue(admin, [id])
      return json({ id })
    }
    if (action === 'update') {
      const patch: Row = {}
      if (b.label !== undefined) patch.label = str(b.label, 80) || null
      if (b.grp !== undefined) patch.grp = str(b.grp, 60) || null
      if (b.mine !== undefined) patch.mine = !!b.mine
      if (b.main !== undefined) patch.main = !!b.main
      if (b.url !== undefined) patch.url = str(b.url, 500) || null
      if (b.goal !== undefined) patch.goal = num(b.goal) && num(b.goal)! > 0 ? Math.round(num(b.goal)!) : null
      if (b.goal_by !== undefined) patch.goal_by = /^\d{4}-\d{2}-\d{2}$/.test(String(b.goal_by ?? '')) ? String(b.goal_by) : null
      const { error } = await admin.from('social_accounts').update(patch).eq('id', accId)
      if (error) return fail(error.message)
      return json({ ok: true })
    }
    if (action === 'archive') {
      await admin.from('social_accounts').update({ archived_at: new Date().toISOString(), status: 'ok' }).eq('id', accId)
      return json({ ok: true })
    }
    if (action === 'refresh') {
      const { data } = await admin.from('social_accounts').select('status, platform').eq('id', accId).maybeSingle()
      const a = data as { status: string; platform: string } | null
      if (!a) return fail('Not found', 404)
      if (a.platform === 'manual') return fail('This account’s numbers are typed in: use Add a reading.')
      if (a.status === 'queued' || a.status === 'running') return fail('Already reading this account.')
      await queue(admin, [accId])
      return json({ ok: true })
    }
    if (action === 'refresh_all') {
      let q = admin.from('social_accounts').select('id').eq('tenant_id', tenant).is('archived_at', null).neq('platform', 'manual').not('status', 'in', '(queued,running)')
      // one platform's page: only its accounts
      const only = Array.isArray(b.platforms) ? (b.platforms as unknown[]).map(String).filter((x) => PLATFORMS[x]) : []
      if (only.length) q = q.in('platform', only)
      const { data } = await q
      const ids = ((data ?? []) as { id: string }[]).map((x) => x.id)
      await queue(admin, ids)
      return json({ queued: ids.length })
    }
    if (action === 'manual') {
      const day = String(b.day ?? '')
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day > istDay()) return fail('Pick a date (today or earlier).')
      const followers = num(b.followers)
      if (followers == null || followers < 0) return fail('Type the followers number.')
      const { error } = await admin.from('social_snaps').upsert({
        tenant_id: tenant, account_id: accId, day, followers, posts: num(b.posts), views: num(b.views), manual: true, extra: { by: memberId },
      }, { onConflict: 'account_id,day' })
      if (error) return fail(error.message)
      await admin.from('social_accounts').update({ status: 'ok', error: null }).eq('id', accId).eq('platform', 'manual')
      return json({ ok: true })
    }
    if (action === 'setup') {
      const c = await cfgOf(admin, tenant)
      return json({
        youtube: !!(c.google_client_id && c.google_client_secret), facebook: !!(c.fb_app_id && c.fb_app_secret),
        youtube_key: !!c.youtube_api_key, apify: !!c.apify_token && c.apify_on,
      })
    }
    if (action === 'yt_connect' || action === 'fb_connect') {
      return json({ url: await connectUrl(admin, tenant, action === 'yt_connect' ? 'youtube' : 'facebook', memberId, String(b.return_to ?? ''), null) })
    }
    if (action === 'yt_remove' || action === 'fb_remove') {
      // the connection stops (status removed), and its accounts stop being tracked (archived: their history stays)
      const now = new Date().toISOString()
      if (action === 'yt_remove') {
        const { data } = await admin.from('social_yt_channels').select('channel_id, handle').eq('id', accId).maybeSingle()
        const ch = data as { channel_id: string; handle: string | null } | null
        await admin.from('social_yt_channels').update({ status: 'removed', secret_id: null }).eq('id', accId)
        if (ch) {
          await admin.from('social_accounts').update({ archived_at: now, status: 'ok' }).eq('tenant_id', tenant).eq('platform', 'youtube').is('archived_at', null)
            .or(`handle.eq.${ch.channel_id}${ch.handle ? `,handle.ilike.${ch.handle}` : ''}`)
        }
      } else {
        const { data } = await admin.from('social_fb_pages').select('page_id, username, ig_username').eq('id', accId).maybeSingle()
        const pg = data as { page_id: string; username: string | null; ig_username: string | null } | null
        await admin.from('social_fb_pages').update({ status: 'removed', secret_id: null }).eq('id', accId)
        if (pg) {
          await admin.from('social_accounts').update({ archived_at: now, status: 'ok' }).eq('tenant_id', tenant).eq('platform', 'facebook').is('archived_at', null)
            .or(`handle.eq.${pg.page_id}${pg.username ? `,handle.ilike.${pg.username}` : ''}`)
          if (pg.ig_username) await admin.from('social_accounts').update({ archived_at: now, status: 'ok' }).eq('tenant_id', tenant).eq('platform', 'instagram').is('archived_at', null).ilike('handle', pg.ig_username)
        }
      }
      return json({ ok: true })
    }
    if (action === 'link_create') {
      const days = Math.max(1, Math.min(90, Number(b.days) || 30))
      const token = randomHex(20)
      const { data, error } = await admin.from('social_links').insert({
        tenant_id: tenant, token, grp: str(b.grp, 60) || null, note: str(b.note, 200) || null, created_by: memberId, expires_at: new Date(Date.now() + days * 86400_000).toISOString(),
      }).select('id').single()
      if (error) return fail(error.message)
      return json({ id: (data as { id: string }).id, token })
    }
    if (action === 'link_stop') {
      await admin.from('social_links').update({ revoked: true }).eq('id', accId)
      return json({ ok: true })
    }
    return fail('Unknown action')
  } catch (e) {
    return fail(e instanceof Stop ? e.message : String((e as Error).message || 'Something went wrong.'))
  }
})
