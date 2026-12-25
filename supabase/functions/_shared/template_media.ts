// A template's header image / video / PDF when a send gives none: the link set with Replace image / video on that
// WhatsApp account (wa_template_media_links), else the template's own approved sample copied into wa-media
// (wa_template_samples). HelloRix has no sample of its own for many templates, so without this such a send is refused.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.49.4'

export async function templateMedia(admin: SupabaseClient, tenantId: string, accountId: string | null, template: string): Promise<string | null> {
  if (!template) return null
  if (accountId) {
    const { data: link } = await admin.from('wa_template_media_links').select('media_url').eq('account_id', accountId).eq('template', template).maybeSingle()
    if (link?.media_url) return String(link.media_url)
  }
  const { data: s } = await admin.from('wa_template_samples').select('media_url').eq('tenant_id', tenantId).eq('template', template).maybeSingle()
  return s?.media_url ? String(s.media_url) : null
}
