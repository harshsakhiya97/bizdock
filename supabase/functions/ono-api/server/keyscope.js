// OnO Intelligence can use its own API keys. While OnO work runs (its routes, its jobs, its tick),
// a key saved in the OnO panel wins; an empty one falls back to the AI EMP key.
import { AsyncLocalStorage } from 'node:async_hooks';
import { getSetting } from './db.js';

const scope = new AsyncLocalStorage();

// key: [label, what OnO uses it for, how to get it]
export const OI_KEYS = {
  gemini_api_key: ['Gemini (Google AI)', 'Reads posts (mood, topic, risk), tags creators, writes briefings', 'aistudio.google.com > Get API key. Turn on billing there to avoid the free daily limit.'],
  apify_token: ['Apify', 'Instagram, Facebook and X posts for Listening; Instagram creators Meta cannot read', 'console.apify.com > Settings > API & Integrations > Personal API token.'],
  youtube_api_key: ['YouTube Data API', 'YouTube channels, videos and comments', 'console.cloud.google.com > APIs > YouTube Data API v3 > Credentials > API key.'],
  meta_ig_token: ['Meta (Instagram) token', 'Free Instagram reading of creator accounts (business / creator)', 'A System User token of your Meta app with instagram_basic, pages_show_list, business_management.'],
  meta_ig_user_id: ['Instagram account ID for that token', 'The 17841... ID of the Instagram account linked to the token', 'Needed only with your own Meta token.'],
  meta_cm_token: ['Meta Creator Marketplace token', 'Reels, audience and search of Instagram creators', 'The token of the Meta app that has Instagram Creator Marketplace access.'],
  meta_cm_ig_id: ['Instagram account ID for the Marketplace token', 'The 17841... ID of the brand account linked to that token', 'Same place as the token.'],
  iclub_api_key: ['Influencers.club', 'Find India creators and read their audience', 'dashboard.influencers.club > API > Your API key.'],
  reddit_client_id: ['Reddit app client ID', 'Reddit posts for Listening', 'reddit.com/prefs/apps > create app (type script) > the ID under the name.'],
  reddit_client_secret: ['Reddit app secret', 'Reddit posts for Listening', 'Same Reddit app > secret.'],
  newsdata_api_key: ['NewsData.io', 'More Indian news for Listening (optional)', 'newsdata.io > Dashboard > API key.'],
  gnews_api_key: ['GNews', 'More news search by keyword (optional)', 'gnews.io > Dashboard > API key.'],
};
export const OI_TEXT = new Set(['meta_ig_user_id', 'meta_cm_ig_id', 'reddit_client_id']); // not secret, shown in full

export const ownKey = (k) => getSetting(`oi_key_${k}`) || '';
export const inOno = () => scope.getStore()?.ono === true;
// The value code should use for key k right now
export function keyFor(k) {
  if (OI_KEYS[k] && inOno()) { const v = ownKey(k); if (v) return v; }
  return getSetting(k);
}
export const runAsOno = (fn) => scope.run({ ono: true }, fn);
// Every job runs in its own scope, so work started from an OnO request never carries OnO keys into other jobs
export const runScoped = (ono, fn) => scope.run({ ono: !!ono }, fn);
// Express middleware: everything after it in this request counts as OnO work
export const onoScope = (req, _res, next) => scope.run({ ono: true }, () => next());
