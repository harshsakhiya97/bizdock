// A workspace's WhatsApp account (System Connections → WhatsApp): the one asked for, else the default one.
// A workspace can have several (WATI and / or Interakt); config.is_default = 'Yes' marks the default.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.49.4'

export type WaAccount = { id: string; label: string | null; is_enabled: boolean; cfg: Record<string, string> }

export async function waAccount(admin: SupabaseClient, tenantId: string, accountId?: unknown): Promise<WaAccount> {
  const want = typeof accountId === 'string' && /^[0-9a-f-]{36}$/i.test(accountId) ? accountId : null
  const { data } = await admin
    .from('integrations')
    .select('id, label, config, is_enabled, connected_at')
    .eq('tenant_id', tenantId)
    .eq('provider', 'whatsapp')
    .order('connected_at')
  const rows = (data ?? []) as { id: string; label: string | null; config: Record<string, string> | null; is_enabled: boolean }[]
  if (!rows.length) throw new Error('WhatsApp is not connected (System Connections).')
  const row = (want && rows.find((r) => r.id === want)) || rows.find((r) => r.config?.is_default === 'Yes') || rows.find((r) => r.is_enabled) || rows[0]
  if (want && row.id !== want) throw new Error('That WhatsApp account isn’t connected any more (System Connections). Pick another account.')
  if (!row.is_enabled) throw new Error(`WhatsApp${row.label ? ` (${row.label})` : ''} is paused in System Connections.`)
  return { id: row.id, label: row.label, is_enabled: row.is_enabled, cfg: (row.config ?? {}) as Record<string, string> }
}

/** the account's BizDock webhook address (made on first ask): HelloRix is told it with each send */
export async function waHookUrl(admin: SupabaseClient, tenantId: string, accountId: string) {
  const base = `${Deno.env.get('SUPABASE_URL')}/functions/v1/wati-webhook?key=`
  const { data: old } = await admin.from('whatsapp_hooks').select('key').eq('integration_id', accountId).maybeSingle()
  if (old?.key) return base + old.key
  const { data: mine } = await admin.from('wa_account_hooks').select('key').eq('integration_id', accountId).maybeSingle()
  if (mine?.key) return base + mine.key
  const { data: made } = await admin.from('wa_account_hooks').upsert({ integration_id: accountId, tenant_id: tenantId }, { onConflict: 'integration_id' }).select('key').single()
  return made?.key ? base + made.key : undefined
}
