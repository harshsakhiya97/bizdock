// Sara (Viral Content Agent) settings. Every value can be changed in Admin > Sara.
import { getSetting, setSetting } from '../db.js';
import { keyFor } from '../keyscope.js';

// key: [default, type, label, group, extra]
export const SARA_FIELDS = {
  // keys
  apify_token: ['', 'secret', 'Apify API token', 'keys', { hint: 'console.apify.com > Settings > API & Integrations. Used for Instagram profiles and reels.' }],
  youtube_api_key: ['', 'secret', 'YouTube Data API v3 key', 'keys', { hint: 'console.cloud.google.com > APIs > YouTube Data API v3 > Credentials. Used for YouTube channels and trending.' }],
  meta_ig_token: ['', 'secret', 'Meta (Instagram) access token', 'keys', { hint: 'Free. System User (never expires) or 60-day token of the Meta app with instagram_basic, instagram_manage_insights, pages_show_list, pages_read_engagement, business_management. Sara checks followers of Business / Creator accounts with it before using Apify.' }],
  meta_cm_token: ['', 'secret', 'Meta Creator Discovery token', 'keys', { hint: 'Page access token (or 60-day user token) of the app "AI EMP Sara" with instagram_creator_marketplace_discovery. Used for creator search by keyword (up to 5,000 calls an hour after App Review).' }],
  meta_cm_ig_id: ['', 'text', 'Brand Instagram account ID for Creator Discovery', 'keys', { hint: 'The 17841... ID of the brand account onboarded to Instagram creator marketplace.' }],
  sara_creator_api: ['1', 'bool', 'Creator search: use Meta Creator Discovery first (keyword search)', 'tracking'],
  sara_creator_api_test: ['0', 'bool', 'Creator search: show Meta test data (only for the App Review recording)', 'tracking', { hint: 'Before App Review, Meta returns made-up creators. Switch on only while recording the review video.' }],
  meta_ig_user_id: ['', 'text', 'Our Instagram account ID (for Meta)', 'keys', { hint: 'The numeric Instagram professional account ID (17841...) linked to the Facebook Page of the token.' }],
  apify_enabled: ['1', 'bool', 'Use Apify (paid backup for Instagram)', 'keys', { hint: 'Off = Instagram uses Meta only (free). The Apify token stays saved, switch on again any time.' }],
  sara_meta_reels: ['1', 'bool', 'Fetch reels from Meta first (free); Apify only for accounts Meta cannot read', 'tracking', { hint: 'Meta reads Business / Creator accounts. Personal accounts, Meta errors and the Meta hourly limit go to Apify.' }],
  iclub_api_key: ['', 'secret', 'Influencers.club API key (OnO creators)', 'keys', { hint: 'dashboard.influencers.club > API > Your API key. Used by OnO Intelligence to find India creators and read audience. Paid in their credits.' }],
  newsdata_api_key: ['', 'secret', 'NewsData.io API key (optional)', 'keys', { hint: 'newsdata.io. Google News works without any key; this adds more Indian news.' }],
  gnews_api_key: ['', 'secret', 'GNews API key (optional, free 100 calls a day)', 'keys', { hint: 'gnews.io > sign up > Dashboard > API key. No card needed. Adds Indian news search by keyword.' }],
  currents_api_key: ['', 'secret', 'Currents API key (optional, free tier)', 'keys', { hint: 'currentsapi.services > sign up > API key. No card needed.' }],
  guardian_api_key: ['', 'secret', 'The Guardian API key (optional, free 500 calls a day)', 'keys', { hint: 'open-platform.theguardian.com > Register developer key. Global news, good for AI / tech / world topics.' }],
  reddit_client_id: ['', 'text', 'Reddit app client ID (optional, free)', 'keys', { hint: 'Reddit blocks anonymous calls from servers. reddit.com/prefs/apps > create app > type "script" > the ID under the app name.' }],
  reddit_client_secret: ['', 'secret', 'Reddit app secret (optional, free)', 'keys', { hint: 'Same Reddit app > "secret". Test checks the ID and secret together.' }],

  // master switches
  sara_enabled: ['1', 'bool', 'Sara is on for all companies', 'general'],
  sara_auto_sync: ['1', 'bool', 'Automatic daily competitor tracking', 'general'],
  sara_auto_market: ['1', 'bool', 'Automatic market scans', 'general'],
  sara_active_days: ['14', 'int', 'Auto work only for companies whose owner logged in within (days)', 'general', { min: 1, max: 365 }],

  // AI
  sara_model_fast: ['', 'text', 'Fast model (scans, ranking, breakdowns). Empty = main Gemini model', 'ai'],
  sara_model_pro: ['gemini-3.1-pro-preview', 'text', 'Writing model (scripts, analysis). If it is not available on the key, Sara uses the main Gemini model', 'ai'],
  sara_gemini_parallel: ['8', 'int', 'Max Gemini calls at the same time (whole platform)', 'ai', { min: 1, max: 100 }],
  sara_use_video: ['1', 'bool', 'Send the reel video (not only audio) to Gemini for on-screen text and visuals', 'ai'],
  sara_yt_minutes: ['12', 'int', 'YouTube breakdown: watch the first N minutes', 'ai', { min: 1, max: 90 }],

  // competitor tracking
  sara_max_competitors: ['15', 'int', 'Max competitors per company', 'tracking', { min: 1, max: 200 }],
  sara_reels_per_comp: ['12', 'int', 'Reels / videos fetched per competitor per refresh', 'tracking', { min: 3, max: 50 }],
  sara_days_back: ['60', 'int', 'Only reels newer than (days)', 'tracking', { min: 7, max: 365 }],
  sara_refresh_hours: ['24', 'int', 'Auto refresh every (hours)', 'tracking', { min: 1, max: 168 }],
  sara_manual_gap_min: ['120', 'int', 'Owner "Refresh now" allowed once every (minutes)', 'tracking', { min: 10, max: 1440 }],
  sara_batch_size: ['20', 'int', 'Accounts per Apify run (bigger = cheaper, slower)', 'tracking', { min: 1, max: 100 }],
  sara_flag_above: ['1.5', 'float', 'Flag a reel when views are this many times the creator average', 'tracking', { min: 1.1, max: 20 }],
  sara_flag_viral: ['3', 'float', 'Mark as VIRAL at this many times the average', 'tracking', { min: 1.5, max: 50 }],
  sara_hot_refresh_hours: ['3', 'int', 'New reels (posted in the last 2 days): check views every (hours). 0 = off', 'tracking', { min: 0, max: 24, hint: 'Catches 200K / 500K / 1M views early. Only creators who posted in the window are fetched, few reels each, so Apify cost stays low.' }],
  sara_hot_window_hours: ['48', 'int', 'A reel counts as "new" for (hours)', 'tracking', { min: 6, max: 168 }],
  sara_hot_reels: ['5', 'int', 'Reels fetched per creator in the quick check', 'tracking', { min: 1, max: 20 }],
  sara_auto_scripts_cap: ['5', 'int', 'Auto scripts: max per company per day (owner can choose less)', 'tracking', { min: 0, max: 50 }],
  apify_reel_actor: ['apify~instagram-reel-scraper', 'text', 'Apify actor: reels', 'tracking'],
  apify_profile_actor: ['dami_studio~instagram-profile-scraper', 'text', 'Apify actor: profiles', 'tracking', { hint: 'Cheaper actor ($0.69 / 1,000). If it fails, Sara retries once with the backup actor below.' }],
  apify_search_actor: ['coregent~instagram-search-scraper', 'text', 'Apify actor: account search (names only)', 'tracking', { hint: 'Cheap search ($1.25 / 1,000) that returns only usernames; followers then come from Meta (free) or the profile actor. Leave empty to use apify~instagram-search-scraper (full profiles, $2.30 / 1,000).' }],
  apify_profile_actor_backup: ['apify~instagram-profile-scraper', 'text', 'Apify actor: profiles (backup)', 'tracking'],

  // market tracker
  sara_market_hours: ['8', 'int', 'Auto market scan every (hours)', 'market', { min: 1, max: 168 }],
  sara_topics_per_scan: ['8', 'int', 'Topics suggested per scan', 'market', { min: 3, max: 20 }],
  sara_src_google_news: ['1', 'bool', 'Source: Google News (free)', 'market'],
  sara_src_gemini_search: ['1', 'bool', 'Source: Gemini with Google Search', 'market'],
  sara_src_youtube: ['1', 'bool', 'Source: YouTube trending in India (needs YouTube key)', 'market'],
  sara_src_newsdata: ['0', 'bool', 'Source: NewsData.io (needs key)', 'market'],
  sara_src_google_trends: ['1', 'bool', 'Source: Google Trends India (what India searches today, free)', 'market'],
  sara_src_reddit: ['1', 'bool', 'Source: Reddit top posts of the week (free; finance: r/IndiaInvestments, r/personalfinanceindia, r/IndianStockMarket)', 'market'],
  sara_src_finance_feeds: ['1', 'bool', 'Source: finance news feeds for finance niches (ET Markets, Moneycontrol, RBI, SEBI, Livemint)', 'market'],
  sara_src_publisher_feeds: ['1', 'bool', 'Source: Indian news site feeds by niche (free, no key: PIB, TOI, The Hindu, NDTV, HT, Indian Express, India Today, BBC Hindi, ET, Business Standard, Inc42, YourStory, Entrackr, tech, education and health feeds)', 'market'],
  sara_src_gdelt: ['1', 'bool', 'Source: GDELT world news index, Indian sites (free, no key)', 'market'],
  sara_src_hackernews: ['1', 'bool', 'Source: Hacker News front page for tech / AI niches (free, no key)', 'market'],
  sara_src_gnews: ['1', 'bool', 'Source: GNews (used only when its key is added)', 'market'],
  sara_src_currents: ['1', 'bool', 'Source: Currents API (used only when its key is added)', 'market'],
  sara_src_guardian: ['1', 'bool', 'Source: The Guardian (used only when its key is added)', 'market'],
  sara_news_cache_min: ['90', 'int', 'Reuse fetched news for (minutes)', 'market', { min: 5, max: 1440 }],

  // credits (₹1 = wallet rate)
  sara_cost_breakdown: ['6', 'int', 'Credits: reel / video breakdown (free if already done for anyone)', 'credits', { min: 0, max: 10000 }],
  sara_cost_reel: ['16', 'int', 'Credits: Instagram reel script', 'credits', { min: 0, max: 10000 }],
  sara_cost_youtube: ['40', 'int', 'Credits: YouTube long-form script', 'credits', { min: 0, max: 10000 }],
  sara_cost_analysis: ['30', 'int', 'Credits: "Why my best content worked" analysis', 'credits', { min: 0, max: 10000 }],
  sara_cost_scan: ['4', 'int', 'Credits: manual market scan (auto scans are free)', 'credits', { min: 0, max: 10000 }],
  sara_cost_plan: ['12', 'int', 'Credits: 7-day content plan', 'credits', { min: 0, max: 10000 }],
  sara_cost_discover: ['4', 'int', 'Credits: search creators by niche (free if someone searched it in the last days)', 'credits', { min: 0, max: 10000 }],
  sara_cost_suggest: ['4', 'int', 'Credits: "Suggest competitors for me"', 'credits', { min: 0, max: 10000 }],
  sara_monthly_scripts: ['0', 'int', 'Fair use: max scripts per company per month (0 = no limit)', 'credits', { min: 0, max: 10000 }],
  sara_niche_directory: ['1', 'bool', 'Creator search: show the saved niche directory (bank) first', 'tracking', { hint: 'Off = every search runs live. The directory stays saved; switch on again any time.' }],
  sara_discover_fresh_after: ['0', 'int', 'Creator search: ignore saved results made before this time (unix seconds, 0 = use all)', 'tracking', { min: 0 }],
  sara_discover_days: ['7', 'int', 'Niche creator search: reuse results for (days)', 'tracking', { min: 1, max: 60 }],
  sara_discover_min_followers: ['10000', 'int', 'Niche creator search: minimum followers', 'tracking', { min: 0, max: 10000000 }],
  sara_result_hours: ['72', 'int', 'Results loop: check a posted reel after (hours)', 'tracking', { min: 12, max: 720 }],
  sara_daily_cap: ['80', 'int', 'Max paid Sara actions per company per day', 'credits', { min: 1, max: 10000 }],
  api_rate_per_min: ['300', 'int', 'Flood guard: max requests per minute per login (whole platform)', 'credits', { min: 30, max: 5000 }],
};

export const GROUPS = [
  ['keys', 'API keys'],
  ['general', 'On / off'],
  ['ai', 'AI models'],
  ['tracking', 'Competitor tracking'],
  ['market', 'Market tracker'],
  ['credits', 'Credits and limits'],
];

export function cfg(key) {
  const f = SARA_FIELDS[key];
  const v = keyFor(key); // OnO work may use its own key
  const raw = v == null || v === '' ? (f ? f[0] : '') : v;
  if (!f) return raw;
  if (f[1] === 'int') return parseInt(raw, 10) || parseInt(f[0], 10) || 0;
  if (f[1] === 'float') return Number(raw) || Number(f[0]) || 0;
  if (f[1] === 'bool') return raw === '1';
  return String(raw);
}

export const maskKey = (k) => (k ? `${k.slice(0, 4)}••••••••${k.slice(-4)}` : '');

export function publicConfig() {
  const out = {};
  for (const [k, [def, type, label, group, extra]] of Object.entries(SARA_FIELDS)) {
    const v = getSetting(k);
    out[k] = type === 'secret'
      ? { type, label, group, set: !!v, masked: maskKey(v || ''), ...extra }
      : { type, label, group, value: v == null || v === '' ? def : v, def, ...extra };
  }
  return { fields: out, groups: GROUPS };
}

// Saves the values that were sent. Secrets: empty = keep the old one, "-" = remove.
export async function saveConfig(values, HttpError) {
  for (const [k, v] of Object.entries(values || {})) {
    const f = SARA_FIELDS[k];
    if (!f || v == null) continue;
    const [, type, label, , extra = {}] = f;
    if (type === 'secret') {
      const s = String(v).trim();
      if (s === '') continue;
      await setSetting(k, s === '-' ? '' : s);
    } else if (type === 'bool') {
      await setSetting(k, v === true || v === '1' || v === 1 ? '1' : '0');
    } else if (type === 'int' || type === 'float') {
      const n = Number(v);
      if (!Number.isFinite(n) || (extra.min != null && n < extra.min) || (extra.max != null && n > extra.max)) {
        throw new HttpError(400, `${label}: enter a number from ${extra.min} to ${extra.max}.`);
      }
      await setSetting(k, String(type === 'int' ? Math.round(n) : n));
    } else {
      const s = String(v).trim();
      if (s && !/^[\w.~\-/]+$/.test(s)) throw new HttpError(400, `${label}: this value looks wrong.`);
      await setSetting(k, s);
    }
  }
}
