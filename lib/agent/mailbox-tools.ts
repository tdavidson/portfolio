// Handlers for the mailbox reading tools (mailbox-tools-manifest.ts). Thin: lib/mailbox/service.ts
// does the work, the same code the /api/mailbox routes call.

import type { AgentToolContext, AgentToolHandler } from '@/lib/accounting/agent-tools'
import { adminOnlyMessage } from '@/lib/access/admin-only'
import {
  disconnectIntake, disconnectMailbox, mailboxStatus, PROVIDERS, requestBackfill, requestIntakeBackfill, setMailboxReading,
  syncIntakeMailbox, syncOwnMailboxes,
} from '@/lib/mailbox/service'
import type { MailboxProvider } from '@/lib/mailbox/types'

function person(ctx: AgentToolContext): string {
  if (!ctx.userId) throw new Error('Mailbox reading acts on a person\'s own mailbox, so it needs a person behind the credential.')
  return ctx.userId
}

function adminOnly(ctx: AgentToolContext, what: string) {
  if (ctx.access.role !== 'admin') throw new Error(adminOnlyMessage(what))
}

const NO_INTAKE = 'No deal intake mailbox is connected. An admin connects one in Settings > Deal intake mailbox (it needs the provider\'s sign-in page).'

function provider(input: any): MailboxProvider {
  const p = input?.provider
  if (!PROVIDERS.includes(p)) throw new Error('provider must be gmail or outlook.')
  return p
}

export const MAILBOX_HANDLERS: Record<string, AgentToolHandler> = {
  mailbox_status: async ctx => {
    const status = await mailboxStatus(ctx.admin, ctx.fundId, person(ctx), ctx.access.role === 'admin')
    const next = !status.enabled
      ? 'Mailbox reading is off for this fund. An admin can turn it on with set_mailbox_reading or in Settings.'
      : status.connections.length === 0
        ? 'Nothing connected yet. The person connects their own mailbox in Settings > Mailbox reading (it needs the provider\'s sign-in page).'
        : undefined
    return { ...status, ...(next ? { next } : {}) }
  },
  mailbox_check: async ctx => {
    const results = await syncOwnMailboxes(ctx.admin, ctx.fundId, person(ctx), 45)
    return {
      results,
      ...(results.length === 0 ? { next: 'The person has no connected mailbox. They connect one in Settings > Mailbox reading.' } : {}),
    }
  },
  mailbox_backfill: async (ctx, input) => {
    const months = Number(input?.months)
    if (!Number.isInteger(months) || months < 1 || months > 24) throw new Error('months must be a whole number from 1 to 24.')
    const from = await requestBackfill(ctx.admin, ctx.fundId, person(ctx), provider(input), months)
    if (!from) throw new Error('That mailbox is not connected. Connect it in Settings > Mailbox reading first.')
    return { from, next: `Older mail from ${from} is read over the next checks. mailbox_check reads some of it now.` }
  },
  mailbox_disconnect: async (ctx, input) => {
    const removed = await disconnectMailbox(ctx.admin, ctx.fundId, person(ctx), provider(input))
    return { removed, next: removed ? 'Disconnected. Mail already taken stays in Inbound.' : 'That mailbox was not connected.' }
  },
  set_mailbox_reading: async (ctx, input) => {
    if (ctx.access.role !== 'admin') throw new Error(adminOnlyMessage('Turning mailbox reading on or off'))
    if (typeof input?.enabled !== 'boolean') throw new Error('enabled must be true or false.')
    await setMailboxReading(ctx.admin, ctx.fundId, input.enabled)
    return { enabled: input.enabled }
  },
  mailbox_intake_check: async ctx => {
    adminOnly(ctx, 'Reading the deal intake mailbox')
    const results = await syncIntakeMailbox(ctx.admin, ctx.fundId, 45)
    return { results, ...(results.length === 0 ? { next: NO_INTAKE } : {}) }
  },
  mailbox_intake_backfill: async (ctx, input) => {
    adminOnly(ctx, 'Reading older mail in the deal intake mailbox')
    const months = Number(input?.months)
    if (!Number.isInteger(months) || months < 1 || months > 24) throw new Error('months must be a whole number from 1 to 24.')
    const from = await requestIntakeBackfill(ctx.admin, ctx.fundId, months)
    if (!from) throw new Error(NO_INTAKE)
    return { from, next: `Older mail from ${from} is read over the next checks. mailbox_intake_check reads some of it now.` }
  },
  mailbox_intake_disconnect: async ctx => {
    adminOnly(ctx, 'Disconnecting the deal intake mailbox')
    const removed = await disconnectIntake(ctx.admin, ctx.fundId)
    return { removed, next: removed ? 'Disconnected. Mail already taken stays in Inbound and Deals.' : 'No deal intake mailbox was connected.' }
  },
}
