// Outbound email provider names, safe to import from client components (no server code).

export const OUTBOUND_PROVIDERS = ['resend', 'postmark', 'gmail', 'outlook'] as const
export type OutboundProvider = typeof OUTBOUND_PROVIDERS[number]

/** Providers that send as a person's own mailbox: From is the connected account, not a typed address. */
export function sendsFromMailbox(provider: string | null | undefined): boolean {
  return provider === 'gmail' || provider === 'outlook'
}
