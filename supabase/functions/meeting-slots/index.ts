// meeting-slots: public, read-only — a team member's free meeting slots.
//
//   GET https://<project>.supabase.co/functions/v1/meeting-slots?member=<team member id>[&days=3][&minutes=60]
//   (on the Pride site: https://pride.viralsakhiya.com/pride/api/slots.php — Harsh's, next 3 days, 1 hour each)
//
// Working hours Mon–Fri 10:00–19:00, Sat 10:00–14:00 (India time), at least an hour from now, not overlapping the
// member's scheduled meetings or booked calls. Worked out by public.member_free_slots.
import { createClient } from 'npm:@supabase/supabase-js@2.49.4'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  const q = new URL(req.url).searchParams
  const member = q.get('member') ?? ''
  if (!/^[0-9a-f-]{36}$/i.test(member)) return json({ error: 'member is required' }, 400)
  const days = Math.max(1, Math.min(14, Number(q.get('days')) || 3))
  const minutes = Math.max(15, Math.min(240, Number(q.get('minutes')) || 60))
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
  const { data, error } = await admin.rpc('member_free_slots', { p_member: member, p_days: days, p_minutes: minutes })
  if (error) return json({ error: error.message }, 500)
  if ((data as { error?: string })?.error) return json(data, 404)
  return json(data)
})
