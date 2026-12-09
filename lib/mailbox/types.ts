// Shapes shared by the mailbox providers (gmail.ts, graph.ts) and the sync (sync.ts).

export type MailboxProvider = 'gmail' | 'outlook'

/** What is read of a message before deciding to keep it. */
export interface MessageHeaders {
  id: string
  from: string | null
  to: string | null
  cc: string | null
  subject: string | null
  messageId: string | null
  date: string | null
  labels?: string[]
}

export interface MailboxConnection {
  id: string
  fundId: string
  userId: string
  provider: MailboxProvider
  email: string
  refreshToken: string
  status: 'active' | 'error' | 'disconnected'
  cursor: Record<string, string> | null
  pushId: string | null
  pushClientState: string | null
  pushExpiresAt: string | null
  backfillFrom: string | null
  backfillDoneAt: string | null
  lastSyncedAt: string | null
  messagesTaken: number
}
