'use client'

import { useEffect, useRef, useState } from 'react'
import { Play } from 'lucide-react'
import { Button } from '@/components/ui/button'

export { isStuckInQueue, STUCK_AFTER_MS } from '@/lib/memo-agent/stuck'

/**
 * "Start now" for a deal whose job is still queued. Jobs normally start the moment they are
 * queued; this runs the worker from the person's own request when one didn't. The caller's
 * polling picks up the job once it is running. It also presses itself once when it appears, so a
 * job left queued (a follow-up after a run ran out of time) starts while the deal page is open.
 */
export function StartNowButton({ dealId, onStarted }: { dealId: string; onStarted?: () => void }) {
  const [state, setState] = useState<'idle' | 'starting' | 'started' | 'error'>('idle')
  const [message, setMessage] = useState<string | null>(null)

  async function start() {
    setState('starting')
    setMessage(null)
    try {
      const res = await fetch(`/api/diligence/${dealId}/agent/start`, { method: 'POST' })
      if (!res.ok) {
        const j = await res.json().catch(() => ({}))
        setState('error')
        setMessage(j.error ?? 'Could not start it.')
        return
      }
      setState('started')
      onStarted?.()
    } catch {
      setState('error')
      setMessage('Could not start it.')
    }
  }

  const autoStarted = useRef(false)
  useEffect(() => {
    if (autoStarted.current) return
    autoStarted.current = true
    void start()
    // Once per mount: a refused start shows its reason and leaves the button to press.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <span className="inline-flex items-center gap-2">
      <Button size="sm" variant="outline" className="h-6 px-2 text-xs" onClick={start} disabled={state === 'starting' || state === 'started'}>
        <Play />
        {state === 'started' ? 'Starting…' : 'Start now'}
      </Button>
      {message && <span className="text-destructive">{message}</span>}
    </span>
  )
}
