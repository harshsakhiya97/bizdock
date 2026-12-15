// BizDock's own app keys (Zoom app …), pasted in the admin (System Connections) and kept in public.platform_secrets
// (no policies: only the service role reads it). A key not saved there falls back to the edge function secret of the
// same name, so nothing changes for keys still set in Supabase.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.49.4'

export async function platformSecret(db: SupabaseClient, key: string): Promise<string> {
  const { data } = await db.from('platform_secrets').select('value').eq('key', key).maybeSingle()
  const saved = String((data as { value?: string } | null)?.value ?? '').trim()
  return saved || (Deno.env.get(key) ?? '').trim()
}
