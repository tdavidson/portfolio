// Shapes shared by the mailbox providers (gmail.ts, graph.ts) and the sync (sync.ts).

export type MailboxProvider = 'gmail' | 'outlook'

/**
 * member: a member's own mailbox, read only for portfolio mail. intake: the fund's deal intake
 * mailbox (such as deals@ on the fund's own domain), connected by an admin and read in full, the
 * way mail sent to the inbound address is.
 */
export type MailboxPurpose = 'member' | 'intake'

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
  purpose: MailboxPurpose
  /** Microsoft 365 shared mailbox read with the signed-in account's access; null = the signed-in mailbox. */
  mailboxAddress: string | null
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
