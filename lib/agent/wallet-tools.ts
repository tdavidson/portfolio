// Handlers for the wallet tools (wallet-tools-manifest.ts). Thin: lib/crypto-wallets/service.ts
// decides who may do what, the same code the /api/crypto routes call.

import type { AgentToolHandler } from '@/lib/accounting/agent-tools'
import { walletActorForTool } from '@/lib/crypto-wallets/actor'
import {
  composition, importWalletCsv, listGroups, listLedger, listTokens, listWallets, saveGroup, saveWallet, saveWalletSettings,
  syncWallet, updateLedgerRows, updateToken, verifyWallet, walletSettings,
} from '@/lib/crypto-wallets/service'
import { saveWalletCredentials } from '@/lib/crypto-wallets/service'
import { postLedgerRows, previewPosting, unpostLedgerRows } from '@/lib/crypto-wallets/posting'
import { applyTokenCutover, previewTokenCutover, undoTokenCutover } from '@/lib/crypto-wallets/cutover'
import { ensureTokenFeeds, priceTokensOn } from '@/lib/crypto-wallets/prices'
import { walletStatement } from '@/lib/crypto-wallets/statement'
import { bookTokenMarks, previewTokenMarks } from '@/lib/crypto-wallets/marks'
import { stageEntries } from '@/lib/crypto-wallets/stage'
import { listAllocations, saveAllocation } from '@/lib/crypto-wallets/allocations'
import { unwrap } from '@/lib/service-outcome'

export const WALLET_HANDLERS: Record<string, AgentToolHandler> = {
  crypto_wallets: async (ctx, input) => {
    const wallets = unwrap(await listWallets(ctx.admin, await walletActorForTool(ctx.admin, ctx), { includeInactive: input?.include_inactive === true }))
    return {
      wallets,
      ...(wallets.length === 0 ? { next: 'No wallet accounts yet. Add one with crypto_wallet_save (the entity, the chain and the public address).' } : {}),
    }
  },
  crypto_wallet_save: async (ctx, input) => {
    const wallet = unwrap(await saveWallet(ctx.admin, await walletActorForTool(ctx.admin, ctx), input ?? {}))
    return {
      wallet,
      next: wallet.provider === 'csv' ? 'Saved. Import its history with crypto_wallet_import_csv.' : 'Saved. Read its history now with crypto_wallet_sync.',
    }
  },
  crypto_wallet_sync: async (ctx, input) => {
    const r = unwrap(await syncWallet(ctx.admin, await walletActorForTool(ctx.admin, ctx), input?.wallet_id))
    return {
      ...r,
      next: r.complete
        ? `Added ${r.added} rows (${r.flagged} set aside as spam). Its history is up to date. Review unclassified rows with crypto_wallet_ledger.`
        : `Added ${r.added} rows so far. The history is long: call crypto_wallet_sync again to carry on.`,
    }
  },
  crypto_wallet_import_csv: async (ctx, input) =>
    unwrap(await importWalletCsv(ctx.admin, await walletActorForTool(ctx.admin, ctx), input?.wallet_id, input?.csv)),
  crypto_wallet_ledger: async (ctx, input) =>
    unwrap(await listLedger(ctx.admin, await walletActorForTool(ctx.admin, ctx), input ?? {})),
  crypto_token_marks_preview: async (ctx, input) => {
    const r = unwrap(await previewTokenMarks(ctx.admin, await walletActorForTool(ctx.admin, ctx), input ?? {}))
    return { ...r, next: r.toBook > 0 ? `${r.toBook} mark(s) to book. Show them, then book the ones the person picks with crypto_token_marks_book.` : 'Nothing to book on that date.' }
  },
  crypto_token_marks_book: async (ctx, input) =>
    unwrap(await bookTokenMarks(ctx.admin, await walletActorForTool(ctx.admin, ctx), input ?? {})),
  crypto_stage_entries: async (ctx, input) => {
    const r = unwrap(await stageEntries(ctx.admin, await walletActorForTool(ctx.admin, ctx), input ?? {}, { deadline: Date.now() + 270_000 }))
    return {
      ...r,
      next: r.status === 'draft' && (r.movements.transactions > 0 || r.marks.booked > 0)
        ? 'The entries are drafts in the journal. Show them (list_journal), then post the ones the person approves with post_drafts.'
        : 'Done.',
    }
  },
  crypto_wallet_verify: async (ctx, input) =>
    unwrap(await verifyWallet(ctx.admin, await walletActorForTool(ctx.admin, ctx), input ?? {})),
  crypto_wallet_statement: async (ctx, input) =>
    unwrap(await walletStatement(ctx.admin, await walletActorForTool(ctx.admin, ctx), input ?? {})),
  crypto_wallet_classify: async (ctx, input) =>
    unwrap(await updateLedgerRows(ctx.admin, await walletActorForTool(ctx.admin, ctx), input ?? {})),
  crypto_tokens: async (ctx, input) =>
    unwrap(await listTokens(ctx.admin, await walletActorForTool(ctx.admin, ctx), { as_of: input?.as_of, include_spam: input?.include_spam === true, held_only: input?.all !== true })),
  crypto_token_update: async (ctx, input) =>
    unwrap(await updateToken(ctx.admin, await walletActorForTool(ctx.admin, ctx), input ?? {})),
  crypto_asset_groups: async ctx => ({ groups: unwrap(await listGroups(ctx.admin, await walletActorForTool(ctx.admin, ctx))) }),
  crypto_asset_group_save: async (ctx, input) =>
    unwrap(await saveGroup(ctx.admin, await walletActorForTool(ctx.admin, ctx), input ?? {})),
  crypto_stablecoin_allocations: async (ctx, input) =>
    unwrap(await listAllocations(ctx.admin, await walletActorForTool(ctx.admin, ctx), { vehicle: input?.vehicle, as_of: input?.as_of })),
  crypto_stablecoin_allocation_save: async (ctx, input) => {
    const r = unwrap(await saveAllocation(ctx.admin, await walletActorForTool(ctx.admin, ctx), input ?? {}))
    return { ...r, next: r.id ? 'Saved. financial_statements shows the stablecoin line split into own use and allocated from allocated_on.' : 'Removed.' }
  },
  crypto_composition: async (ctx, input) =>
    unwrap(await composition(ctx.admin, await walletActorForTool(ctx.admin, ctx), { as_of: input?.as_of, by: input?.by, compare_to: input?.compare_to })),
  crypto_wallet_settings: async (ctx, input) => {
    const actor = await walletActorForTool(ctx.admin, ctx)
    if (input?.zerion_api_key === undefined && input?.digital_assets_line === undefined && input?.price_cadence === undefined && input?.price_weekday === undefined && input?.entry_mode === undefined) {
      return unwrap(await walletSettings(ctx.admin, actor))
    }
    return unwrap(await saveWalletSettings(ctx.admin, actor, {
      zerion_api_key: input.zerion_api_key, digital_assets_line: input.digital_assets_line, price_cadence: input.price_cadence, price_weekday: input.price_weekday, entry_mode: input.entry_mode,
    }))
  },
  crypto_wallet_post_preview: async (ctx, input) => {
    const r = unwrap(await previewPosting(ctx.admin, await walletActorForTool(ctx.admin, ctx), input ?? {}))
    return { ...r, next: r.ready > 0 ? `${r.ready} transaction(s) ready. Say what they will write, then post them with crypto_wallet_post.` : 'Nothing is ready to post. Fix what each blocked transaction says first.' }
  },
  crypto_wallet_post: async (ctx, input) =>
    unwrap(await postLedgerRows(ctx.admin, await walletActorForTool(ctx.admin, ctx), input ?? {})),
  crypto_wallet_unpost: async (ctx, input) =>
    unwrap(await unpostLedgerRows(ctx.admin, await walletActorForTool(ctx.admin, ctx), input ?? {})),
  crypto_token_prices: async (ctx, input) => {
    const actor = await walletActorForTool(ctx.admin, ctx)
    const out: Record<string, unknown> = {}
    if (input?.setup_feeds) out.feeds = unwrap(await ensureTokenFeeds(ctx.admin, actor, { dry_run: input?.dry_run === true })).feeds
    if (input?.date || !input?.setup_feeds) out.prices = unwrap(await priceTokensOn(ctx.admin, actor, { date: input?.date }))
    return out
  },
  crypto_cutover_preview: async (ctx, input) =>
    unwrap(await previewTokenCutover(ctx.admin, await walletActorForTool(ctx.admin, ctx), input ?? {})),
  crypto_cutover: async (ctx, input) =>
    unwrap(await applyTokenCutover(ctx.admin, await walletActorForTool(ctx.admin, ctx), input ?? {})),
  crypto_cutover_undo: async (ctx, input) =>
    unwrap(await undoTokenCutover(ctx.admin, await walletActorForTool(ctx.admin, ctx), input ?? {})),
  crypto_wallet_credentials: async (ctx, input) =>
    unwrap(await saveWalletCredentials(ctx.admin, await walletActorForTool(ctx.admin, ctx), input ?? {})),
}
