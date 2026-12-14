import { supabase } from '@/lib/supabase'

/** BizDock's own Google app (Google Ads): its keys are saved here (admin) and read by the google-oauth and google-ads functions */
// (no developer token: Google ended them in September 2026; API access follows the Cloud project's level)
export type GoogleKey = 'GOOGLE_OAUTH_CLIENT_ID' | 'GOOGLE_OAUTH_CLIENT_SECRET' | 'YOUTUBE_API_KEY'
export type GoogleKeyStatus = { key: GoogleKey; is_set: boolean; preview: string | null; updated_at: string | null }
export type GoogleConnection = { tenant_name: string; google_email: string | null; accounts: number; status: string; last_error: string | null; connected_at: string }

/** what goes into the OAuth client's Authorized redirect URIs: on bizdock.in, forwarded to the google-oauth function by
 *  site-api/ (npm run deploy:api) */
export const GOOGLE_REDIRECT_URL = 'https://bizdock.in/api/google-oauth.php'
/** the Social Media Tracker's Sign in with Google (YouTube) comes back here (bizdock.in .htaccess → social-tracker) */
export const YOUTUBE_REDIRECT_URL = 'https://bizdock.in/connect/google/callback'

export async function googleAppStatus() {
  const { data, error } = await supabase.rpc('admin_platform_secrets')
  if (error) throw new Error(error.message)
  return ((data ?? []) as GoogleKeyStatus[]).filter((k) => k.key === 'GOOGLE_OAUTH_CLIENT_ID' || k.key === 'GOOGLE_OAUTH_CLIENT_SECRET' || k.key === 'YOUTUBE_API_KEY')
}

/** saves the filled-in keys (an empty one keeps what's saved) */
export async function saveGoogleApp(values: Partial<Record<GoogleKey, string>>) {
  for (const [key, value] of Object.entries(values)) {
    if (!value?.trim()) continue
    const { error } = await supabase.rpc('admin_set_platform_secret', { p_key: key, p_value: value.trim() })
    if (error) throw new Error(error.message)
  }
}

export async function googleConnections() {
  const { data, error } = await supabase.rpc('admin_google_connections')
  if (error) throw new Error(error.message)
  return (data ?? []) as GoogleConnection[]
}

/** Claude in Chrome: sets up BizDock's Google side (Cloud project and its Google Ads API access, OAuth client) */
export const GOOGLE_APP_PROMPT = `I'm setting up BizDock's own Google Ads app, signed in to Google as tech@bizdock.in (if there's no Google account for that email yet, stop and tell me — I'll create it). Stop and ask me whenever Google asks for a password, verification code, payment details, or to accept terms or an agreement — I'll do those myself. Never copy or show any secret, token or client secret: stop on that screen so I copy it myself. Don't submit anything for Google review without asking me first.

1. Google Cloud: https://console.cloud.google.com → new project "BizDock" → APIs & Services → Library → enable "Google Ads API". (Google ended developer tokens in September 2026: API access now follows this project.)

2. Google Ads API → Overview (in this project): tell me the access level shown (Test, Explorer, Basic, Standard). If it's Test, open "Upgrade access level" → apply for Explorer access: company BizDock, website https://bizdock.in, contact tech@bizdock.in, use: reporting only — "BizDock is a CRM for small businesses. Our clients connect their own Google Ads accounts with Google sign-in and BizDock reads their campaign, ad group and ad performance (spend, impressions, clicks, conversions) for their dashboards. Read-only: BizDock never creates or changes campaigns, budgets or bids." Stop before submitting so I can check it.

3. (No manager account or developer token is needed any more.)

4. Google Auth Platform / OAuth consent screen: app name BizDock, user support email tech@bizdock.in, Audience External, app home page https://bizdock.in, privacy policy https://bizdock.in/privacy-policy.html, terms https://bizdock.in/terms.html, authorized domain bizdock.in, developer contact tech@bizdock.in. Data access / scopes: add https://www.googleapis.com/auth/adwords. Save. Don't publish or submit for verification yet — ask me.

5. Clients / Credentials → Create OAuth client ID → Web application, name "BizDock", Authorized redirect URI: ${GOOGLE_REDIRECT_URL} → Create → stop on the screen with the Client ID and Secret so I copy them myself.

6. Google Search Console (https://search.google.com/search-console) → add property: Domain bizdock.in → show me the TXT record it asks for (I'll add it in GoDaddy) → stop.

At the end, tell me what's done and anything still waiting on me or on Google.`
