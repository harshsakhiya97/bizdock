import { supabase } from '@/lib/supabase'

/** BizDock's own Meta app (Facebook pages + Instagram for the Social Media Tracker): its keys are saved here (admin) and
 *  read by the social-tracker function. (Meta Ads still uses the meta-oauth function's own keys.) */
export type MetaKey = 'META_SOCIAL_APP_ID' | 'META_SOCIAL_APP_SECRET' | 'META_SOCIAL_CONFIG_ID'
export type MetaKeyStatus = { key: MetaKey; is_set: boolean; preview: string | null; updated_at: string | null }

/** Facebook Login for Business → Settings → Valid OAuth Redirect URIs: on bizdock.in (.htaccess), forwarded to social-tracker */
export const META_REDIRECT_URL = 'https://bizdock.in/connect/facebook/callback'

export async function metaAppStatus() {
  const { data, error } = await supabase.rpc('admin_platform_secrets')
  if (error) throw new Error(error.message)
  return ((data ?? []) as MetaKeyStatus[]).filter((k) => k.key.startsWith('META_SOCIAL_'))
}

/** saves the filled-in keys (an empty one keeps what's saved) */
export async function saveMetaApp(values: Partial<Record<MetaKey, string>>) {
  for (const [key, value] of Object.entries(values)) {
    if (!value?.trim()) continue
    const { error } = await supabase.rpc('admin_set_platform_secret', { p_key: key, p_value: value.trim() })
    if (error) throw new Error(error.message)
  }
}

/** Claude in Chrome: checks / finishes the Meta app's Social Media Tracker set-up */
export const META_APP_PROMPT = `Check my existing Meta app "BizDock" (App ID 4226204337511405) on developers.facebook.com for BizDock's Social Media Tracker. I'm already signed in. Don't type any password, don't paste any App Secret into this chat, and ask me before anything that submits, verifies, publishes or switches the app mode. This app is also used for Meta Ads: only add, never remove or change existing settings.

1. App settings → Basic: App domains include bizdock.in; Privacy Policy https://bizdock.in/privacy-policy.html; Terms https://bizdock.in/terms.html; Data deletion instructions https://bizdock.in/privacy-policy.html#data-deletion.
2. Facebook Login for Business → Settings → Valid OAuth Redirect URIs include ${META_REDIRECT_URL} (keep the others).
3. Facebook Login for Business → Configurations: "BizDock Social – pages & IG" (General, User access token) with pages_show_list, pages_read_engagement, pages_read_user_content, read_insights, business_management, instagram_basic, instagram_manage_insights. Tell me its Configuration ID.
4. App roles → Roles: ask me whose Facebook accounts to add as Testers, then add them.
5. Don't submit App Review. List what it asks for each permission above, and whether the business portfolio is verified.

At the end tell me what was already right, what you changed, and the Configuration ID.`
