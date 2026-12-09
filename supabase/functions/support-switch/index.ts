// support-switch: our support team logs in as one of a workspace's users (header → Switch user), to see and fix
// exactly what that person sees.
//
//   POST { tenant_id, action: 'list' }               → { members: [{ id, name, email, role }] }  (active, with a login; not support)
//   POST { tenant_id, action: 'switch', member_id }  → { token_hash, email, name }  the browser signs in with it (verifyOtp)
//
// Only a support member (tenant_members.is_support) of THAT workspace may call it. A switch can't go to another
// support account. Every switch is written to support_switch_log. The way back to support is kept in the browser.
import { createClient } from 'npm:@supabase/supabase-js@2.49.4'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
const fail = (message: string, status = 400) => json({ error: message }, status)

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return fail('Use POST', 405)
  const url = Deno.env.get('SUPABASE_URL')!
  const asCaller = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } })
  const admin = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })

  const { data: me } = await asCaller.auth.getUser()
  if (!me.user) return fail('Please log in again.', 401)
  let body: Record<string, unknown>
  try {
    body = await req.json()
  } catch {
    return fail('Bad request')
  }
  const tenantId = String(body.tenant_id ?? '')
  if (!tenantId) return fail('Missing workspace')

  // the caller must be support in this workspace
  const { data: mine } = await admin
    .from('tenant_members')
    .select('id, is_support, status')
    .eq('tenant_id', tenantId)
    .eq('user_id', me.user.id)
    .maybeSingle()
  if (!mine || !mine.is_support || mine.status !== 'active') return fail('Only the support team can switch users.', 403)

  // the workspace's people who can be switched to
  const { data: rows, error } = await admin
    .from('tenant_members')
    .select('id, user_id, is_support, status, roles(name, level)')
    .eq('tenant_id', tenantId)
    .eq('status', 'active')
    .not('user_id', 'is', null)
  if (error) return fail(error.message, 500)
  type R = { id: string; user_id: string; is_support: boolean; roles: { name: string; level: number } | null }
  const members = ((rows ?? []) as unknown as R[]).filter((r) => !r.is_support)
  const { data: profs } = await admin.from('profiles').select('id, full_name, email').in('id', members.map((m) => m.user_id))
  const prof = new Map(((profs ?? []) as { id: string; full_name: string | null; email: string | null }[]).map((p) => [p.id, p]))
  const people = members
    .filter((r) => prof.get(r.user_id)?.email)
    .map((r) => {
      const p = prof.get(r.user_id)!
      return { id: r.id, user_id: r.user_id, name: p.full_name || String(p.email).split('@')[0], email: String(p.email), role: r.roles?.name ?? '', level: r.roles?.level ?? 99 }
    })
    .sort((a, b) => a.level - b.level || a.name.localeCompare(b.name))

  if (body.action === 'list') return json({ members: people.map(({ id, name, email, role }) => ({ id, name, email, role })) })

  if (body.action === 'switch') {
    const target = people.find((p) => p.id === String(body.member_id ?? ''))
    if (!target) return fail('That user can’t be switched to (not active, no login, or a support account).', 404)
    const { data: link, error: le } = await admin.auth.admin.generateLink({ type: 'magiclink', email: target.email })
    const hash = link?.properties?.hashed_token
    if (le || !hash) return fail(le?.message ?? 'Couldn’t start the switch.', 500)
    await admin.from('support_switch_log').insert({ tenant_id: tenantId, by_member: mine.id, to_member: target.id, by_email: me.user.email ?? null, to_email: target.email })
    return json({ token_hash: hash, email: target.email, name: target.name, user_id: target.user_id })
  }
  return fail('Unknown action')
})
