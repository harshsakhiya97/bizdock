export type TenantRow = {
  id: string
  name: string
  tenant_key: string
  app_name: string
  logo_url: string | null
  favicon_url: string | null
  primary_color: string
  status: 'active' | 'suspended'
  plan: string | null
  enabled_modules: string[]
  /** what this client may connect, e.g. { whatsapp: { allowed: true, provider: 'wati' } } */
  connections: {
    whatsapp?: { allowed: boolean; provider: WhatsAppProvider | null }
  } & Partial<Record<OtherConnection, { allowed: boolean }>>
  supabase_url: string | null
  supabase_key: string | null
  created_at: string
  updated_at: string
}

export type DomainRow = {
  id: string
  tenant_id: string
  domain: string
  is_primary: boolean
  created_at: string
}

/** Tenant list row: tenant + its domains + business count */
export type TenantListRow = TenantRow & {
  tenant_domains: Pick<DomainRow, 'domain' | 'is_primary'>[]
  businesses: { count: number }[]
}

/** Modules a tenant can be given. Keys match the permission keys used by tenant roles. */
export const MODULES: { key: string; label: string; description: string }[] = [
  { key: 'dashboard', label: 'Dashboard', description: 'Overview across all businesses and per business' },
  { key: 'leads', label: 'Leads & Contacts', description: 'Capture and tag leads from every source' },
  { key: 'pipelines', label: 'Pipelines', description: 'Custom sales stages per business / product' },
  { key: 'follow_ups', label: 'Follow-ups', description: 'WhatsApp and call follow-up rules' },
  { key: 'calling', label: 'Calling Team', description: 'Shared calling queue and call outcomes' },
  { key: 'funnels', label: 'Funnels', description: 'Webinar and VSL tracking' },
  { key: 'payments', label: 'Payments & Sales', description: 'Online and offline payments, part-payments' },
  { key: 'finance', label: 'Finance', description: 'Income, expenses and profit per business' },
  { key: 'widgets', label: 'Widgets', description: 'Widgets (details to come)' },
  { key: 'team', label: 'Team & Salary', description: 'Employee logins, roles and salary' },
  { key: 'settings', label: 'Settings', description: 'Businesses and app settings' },
]

/** hostname check: lowercase labels separated by dots, ending in a TLD */
export function isValidDomain(value: string) {
  return /^(?=.{1,253}$)(?:(?!-)[a-z0-9-]{1,63}(?<!-)\.)+[a-z]{2,63}$/.test(value)
}

export function isValidHexColor(value: string) {
  return /^#[0-9a-fA-F]{6}$/.test(value)
}

export type WhatsAppProvider = 'wati' | 'interakt' | 'dovesoft' | 'aisensy' | 'meta'
export const WHATSAPP_PROVIDERS: { key: WhatsAppProvider; label: string; description: string }[] = [
  { key: 'wati', label: 'WATI', description: 'API endpoint + access token from WATI → API Docs' },
  { key: 'interakt', label: 'Interakt', description: 'Secret key from Interakt → Settings → Developer Setting' },
  { key: 'dovesoft', label: 'Dovesoft', description: 'API key + WhatsApp number from Dovesoft' },
  { key: 'aisensy', label: 'AiSensy', description: 'API key from AiSensy → Manage → API key' },
  { key: 'meta', label: 'Meta (Cloud API)', description: 'Phone number ID + permanent access token from Meta Business' },
]

export type OtherConnection = 'tagmango' | 'facebook_ads' | 'callyzer' | 'zoom' | 'voice_call' | 'perisclaw' | 'razorpay' | 'google_ads' | 'google_drive' | 'my_google_drive' | 'gemini' | 'hellorix' | 'claude' | 'zoho'
export const OTHER_CONNECTIONS: { key: OtherConnection; label: string; description: string }[] = [
  { key: 'tagmango', label: 'TagMango', description: 'Courses, students and purchases from TagMango (API key + white-label host)' },
  { key: 'facebook_ads', label: 'Facebook Ads account', description: 'Ad spend and results per campaign, Facebook lead forms' },
  { key: 'callyzer', label: 'Callyzer', description: 'Call logs from the team’s phones, matched to leads' },
  { key: 'zoom', label: 'Zoom', description: 'Webinars and meetings from the calendar, attendance' },
  { key: 'voice_call', label: 'Voice Call', description: 'Automatic one-way voice calls and click-to-call' },
  { key: 'perisclaw', label: 'Perisclaw', description: 'Perisclaw API' },
  { key: 'razorpay', label: 'Razorpay', description: 'Payments from the Razorpay account, every 5 minutes, matched to leads' },
  { key: 'google_ads', label: 'Google Ads', description: 'Google Ads spend per campaign / ad group / ad, every 3 hours' },
  { key: 'google_drive', label: 'Google Drive', description: 'The client’s Google Drive in the CRM (Drive page), and Zoom recordings saved into it' },
  { key: 'my_google_drive', label: 'My Google Drive (personal)', description: 'Each team member connects their own Drive (My Profile → My connections); private to them' },
  { key: 'gemini', label: 'Gemini AI', description: 'Google Gemini API key and model, for AI features (AI Insights)' },
  { key: 'hellorix', label: 'AI Calling (HelloRix)', description: 'AI voice calls to leads with a script; outcome, summary, answers and cost' },
  { key: 'zoho', label: 'Zoho CRM', description: 'Copies the client’s Zoho CRM (leads, contacts, deals, products, invoices, tasks, calls, notes, users) while they move off Zoho' },
  { key: 'claude', label: 'Claude API', description: 'Anthropic Claude key and model; fixes the speaker labels of old call transcripts (Sync transcripts)' },
]
