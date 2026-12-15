'use client'

import { useState } from 'react'
import { Play } from 'lucide-react'
import { Button } from '@/components/ui/button'

/** A job still queued after this long missed its start: offer to start it by hand. */
export const STUCK_AFTER_MS = 60_000

export function isStuckInQueue(job: { status: string; started_at: string | null; enqueued_at: string | null } | null | undefined, now = Date.now()): boolean {
  if (!job || job.status !== 'pending' || job.started_at || !job.enqueued_at) return false
  return now - new Date(job.enqueued_at).getTime() > STUCK_AFTER_MS
}

/**
 * "Start now" for a deal whose job is still queued. Jobs normally start the moment they are
 * queued; this runs the worker from the person's own request when one didn't. The caller's
 * polling picks up the job once it is running.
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
