import { supabase } from '@/lib/supabase'

/** BizDock's own Zoom app: its keys are saved here (admin) and read by the zoom, zoom-oauth and zoom-webhook functions */
export type SecretKey = 'ZOOM_OAUTH_CLIENT_ID' | 'ZOOM_OAUTH_CLIENT_SECRET' | 'ZOOM_WEBHOOK_SECRET'
export type SecretStatus = { key: SecretKey; is_set: boolean; preview: string | null; updated_at: string | null }
export type ZoomConnection = { tenant_name: string; zoom_email: string | null; status: string; last_error: string | null; connected_at: string }

/** what goes into the Zoom app's settings: on bizdock.in (Zoom only accepts verified domains), forwarded to the
 *  zoom-oauth / zoom-webhook functions by site-api/ (npm run deploy:api) */
export const ZOOM_REDIRECT_URL = 'https://bizdock.in/api/zoom-oauth.php'
export const ZOOM_EVENT_URL = 'https://bizdock.in/api/zoom-webhook.php'

export async function zoomAppStatus() {
  const { data, error } = await supabase.rpc('admin_platform_secrets')
  if (error) throw new Error(error.message)
  // the Zoom app's own keys (the list also holds the Google Ads app's)
  return ((data ?? []) as SecretStatus[]).filter((k) => k.key.startsWith('ZOOM_'))
}

/** saves the filled-in keys (an empty one keeps what's saved) */
export async function saveZoomApp(values: Partial<Record<SecretKey, string>>) {
  for (const [key, value] of Object.entries(values)) {
    if (!value?.trim()) continue
    const { error } = await supabase.rpc('admin_set_platform_secret', { p_key: key, p_value: value.trim() })
    if (error) throw new Error(error.message)
  }
}

export async function zoomConnections() {
  const { data, error } = await supabase.rpc('admin_zoom_connections')
  if (error) throw new Error(error.message)
  return (data ?? []) as ZoomConnection[]
}

/** Claude in Chrome: creates the Zoom app with BizDock's settings */
export const ZOOM_APP_PROMPT = `I'm signed in to the Zoom App Marketplace (marketplace.zoom.us) as tech@bizdock.in. Create BizDock's Zoom app with exactly these settings. Stop and ask me whenever Zoom asks for a password, a verification code, payment details, or to accept an agreement — I'll do those myself. Don't publish or submit the app for review.

1. Develop → Build App → choose "General App". App name: BizDock. How it's managed: "User-managed app". (Not Server-to-Server, not Webhook-only.)

2. Basic Information → OAuth Information:
   - OAuth Redirect URL: ${ZOOM_REDIRECT_URL}
   - OAuth Allow List: add the same URL.
   Save.

3. Scopes → Add Scopes. Add the scopes for these (pick Zoom's matching granular scopes; tell me the exact scope names you added):
   - User: view the user's own profile (users/me)
   - Meeting: view, create, update and delete meetings and list a user's meetings; view past meetings and their instances; add and view registrants and registration questions
   - Webinar: view, create, update and delete webinars; add and view registrants
   - Cloud Recording: view the recordings of a meeting
   - Report: view meeting and webinar participant reports, polls, and Q&A
   (BizDock deletes a meeting or webinar in Zoom only when the user deletes it in BizDock.) Don't add scopes for recordings deletion, chat, contacts, phone or account settings.

4. Features → Access → turn on "Event Subscription":
   - Subscription name: BizDock recordings
   - Event notification endpoint URL: ${ZOOM_EVENT_URL}
   - Add events: Recording → "All Recordings have completed" (recording.completed), and App → "App deauthorized" (app_deauthorized).
   Save. If Zoom asks to validate the endpoint, press Validate and tell me if it fails.

5. Information page: Developer contact name "BizDock", email tech@bizdock.in, company "BizDock". Leave the privacy policy / terms / support URLs empty if they're optional now; if they're required to save, tell me which ones and stop.

6. When done, tell me:
   - the Client ID (Development and Production, if both are shown),
   - the exact scope names added,
   - whether the event endpoint validated,
   - where on the page the Client Secret and the Event "Secret Token" are, but DON'T copy or show the secrets — I'll copy them myself.`
