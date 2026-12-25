import { useState } from 'react'
import { Check, Copy } from 'lucide-react'
import { supabase } from '@/lib/supabase'

/** reads a saved platform key back (BizDock admins only; each read is logged in platform_secret_reads) */
async function revealPlatformSecret(key: string) {
  const { data, error } = await supabase.rpc('admin_reveal_platform_secret', { p_key: key })
  if (error) throw new Error(error.message)
  return String(data ?? '')
}

/** Admin → System Connections: the "Copy" button beside a saved key — copies its full value, never shows it */
export function CopySavedKey({ k, isSet }: { k: string; isSet: boolean | undefined }) {
  const [state, setState] = useState<'idle' | 'busy' | 'done' | 'err'>('idle')
  const [msg, setMsg] = useState('')
  if (!isSet) return null
  async function copy() {
    setState('busy')
    setMsg('')
    try {
      const value = revealPlatformSecret(k)
      // Safari wants the clipboard write started inside the click: hand it the pending value
      if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
        await navigator.clipboard.write([new ClipboardItem({ 'text/plain': value.then((v) => new Blob([v], { type: 'text/plain' })) })])
      } else {
        await navigator.clipboard.writeText(await value)
      }
      setState('done')
      window.setTimeout(() => setState('idle'), 1500)
    } catch (err) {
      setState('err')
      setMsg((err as Error).message || 'Couldn’t copy')
      window.setTimeout(() => setState('idle'), 3000)
    }
  }
  return (
    <button type="button" className="btn btn-outline" title={state === 'err' ? msg : 'Copy the saved key'} disabled={state === 'busy'} onClick={() => void copy()} style={{ whiteSpace: 'nowrap' }}>
      {state === 'done' ? <Check size={14} /> : <Copy size={14} />} {state === 'done' ? 'Copied' : state === 'err' ? 'Couldn’t copy' : 'Copy'}
    </button>
  )
}
