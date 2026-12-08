// What posting a set of classified wallet movements would write: pure, so the rules are tested
// without a database, and the preview a person sees is exactly what posting does.
//
// One on-chain transaction is posted as a unit: a swap's two sides and its gas belong together, and
// posting half of one would leave 1360 (securities received, the in-kind clearing account) out of
// balance. Each movement becomes the holding transaction the books already understand:
//
//   buy (in)              a purchase of the token's holding, paid in cash (matched to the bank later)
//   sell (out)            an exit of the token's holding for cash; basis from the fund's lot method
//   swap                  exits of what left and purchases of what arrived, all settled in kind
//                         through 1360, so no cash moves and the two sides net to zero there
//   income (in)           income in kind (staking, airdrop): the value is income and the units' basis
//   transfer_external out paying for a holding: an exit of the token in kind and a purchase of that
//                         holding in kind (an investment paid in tokens)
//   transfer_internal     nothing: units move between the entity's own wallets
//   fee (gas)             on a transaction that acquires something, an acquisition cost of it
//                         (capitalised) and an in-kind exit of the gas token; otherwise the gas
//                         token's units written off (their basis is a realized loss)
//
// What the books cannot be told without a person (an unclassified movement, a token mapped to no
// holding, an inbound transfer from outside, a missing value) stops the transaction with a sentence.

export interface PlanRow {
  id: string
  walletId: string
  txHash: string | null
  date: string
  direction: 'in' | 'out'
  units: string
  valueUsd: number | null
  isFee: boolean
  classification: string
  status: string
  tokenId: string | null
  counterparty: string | null
  paysForCompanyId: string | null
  incomeKind: string | null
}

export interface PlanWallet { id: string; vehicle: string | null; label: string | null; address: string }
export interface PlanToken { id: string; symbol: string; companyId: string | null; status: string }

export type PlanLine =
  | { kind: 'investment'; rowIds: string[]; companyId: string; units: number | null; cost: number; inKind: number; fee: number; memo: string }
  | { kind: 'proceeds'; rowIds: string[]; companyId: string; units: number; gross: number; inKind: number; memo: string }
  | { kind: 'income'; rowIds: string[]; companyId: string; units: number; amount: number; incomeKind: 'staking' | 'airdrop' | 'other'; memo: string }

export interface PlanGroup {
  key: string
  date: string
  vehicle: string | null
  walletId: string
  txHash: string | null
  rowIds: string[]
  lines: PlanLine[]
  /** True when the rows post with no holding transaction (a move between own wallets). */
  noEntry: boolean
  problem: string | null
}

const r2 = (n: number) => Math.round(n * 100) / 100

/** Split `total` across weights to the cent, the remainder on the largest share, so the parts sum exactly. */
export function allocate(total: number, weights: number[]): number[] {
  const sum = weights.reduce((s, w) => s + w, 0)
  if (weights.length === 0) return []
  const parts = weights.map(w => (sum > 0 ? r2((total * w) / sum) : r2(total / weights.length)))
  const diff = r2(total - parts.reduce((s, p) => s + p, 0))
  if (diff !== 0) {
    let big = 0
    weights.forEach((w, i) => { if (w > weights[big]) big = i })
    parts[big] = r2(parts[big] + diff)
  }
  return parts
}

/** Group posting candidates by on-chain transaction (a row without a hash stands alone). */
export function groupRows(rows: PlanRow[]): PlanRow[][] {
  const groups = new Map<string, PlanRow[]>()
  for (const r of rows) {
    const key = r.txHash ? `${r.walletId}:${r.txHash}` : `${r.walletId}:row:${r.id}`
    groups.set(key, [...(groups.get(key) ?? []), r])
  }
  return Array.from(groups.values()).sort((a, b) => a[0].date.localeCompare(b[0].date))
}

export function planGroup(
  rows: PlanRow[],
  ctx: {
    wallets: Map<string, PlanWallet>
    tokens: Map<string, PlanToken>
    holdingNames: Map<string, string>
    /** Addresses of the fund's wallets, with the entity each belongs to. */
    ownAddresses: Map<string, string | null>
  },
): PlanGroup {
  const first = rows[0]
  const wallet = ctx.wallets.get(first.walletId)
  const base: PlanGroup = {
    key: first.txHash ? `${first.walletId}:${first.txHash}` : `${first.walletId}:row:${first.id}`,
    date: rows.map(r => r.date).sort()[0], vehicle: wallet?.vehicle ?? null, walletId: first.walletId, txHash: first.txHash,
    rowIds: rows.map(r => r.id), lines: [], noEntry: false, problem: null,
  }
  const stop = (problem: string): PlanGroup => ({ ...base, lines: [], problem })
  if (!wallet?.vehicle) return stop('The wallet is not held by an entity, so there are no books to post to.')
  const live = rows.filter(r => r.status === 'unmatched' && r.classification !== 'spam')
  if (live.length === 0) return stop('Nothing here is waiting to be posted.')
  const where = `${wallet.label ?? 'the wallet'} on ${base.date}`
  const sym = (r: PlanRow) => (r.tokenId ? ctx.tokens.get(r.tokenId)?.symbol : null) ?? 'a token'
  const holdingOf = (r: PlanRow): string | null => {
    const t = r.tokenId ? ctx.tokens.get(r.tokenId) : null
    return t && t.status === 'active' ? t.companyId : null
  }
  const name = (companyId: string) => ctx.holdingNames.get(companyId) ?? 'the holding'
  const units = (r: PlanRow) => Number(r.units)

  const fees = live.filter(r => r.isFee || r.classification === 'fee')
  const moves = live.filter(r => !fees.includes(r))
  const unclassified = moves.filter(r => r.classification === 'unclassified')
  if (unclassified.length > 0) return stop(`${sym(unclassified[0])} ${unclassified[0].direction === 'in' ? 'in' : 'out'} on ${base.date} is not classified yet.`)

  // Everything that needs a holding must have one.
  const needsHolding = moves.filter(r => r.classification !== 'transfer_internal' && r.classification !== 'other')
  for (const r of [...needsHolding, ...fees]) {
    if (!holdingOf(r)) return stop(`${sym(r)} is not mapped to a holding. Map it on the Tokens tab, then post.`)
  }
  const needsValue = moves.filter(r => ['buy', 'sell', 'swap', 'income', 'transfer_external'].includes(r.classification))
  for (const r of needsValue) {
    if (r.valueUsd === null && !(r.classification === 'swap' && moves.some(m => m.classification === 'swap' && m.direction !== r.direction && m.valueUsd !== null))) {
      return stop(`${sym(r)} ${r.direction} in ${where} has no dollar value. Enter one, then post.`)
    }
  }
  if (moves.some(r => r.classification === 'other')) {
    return stop(`A movement in ${where} is classified as other, which has no rule for the books. Reclassify it, or set it aside.`)
  }

  const lines: PlanLine[] = []
  let acquisitionIndex = -1

  // Swaps: what left pays for what arrived, at one total.
  const swapOut = moves.filter(r => r.classification === 'swap' && r.direction === 'out')
  const swapIn = moves.filter(r => r.classification === 'swap' && r.direction === 'in')
  if (swapOut.length || swapIn.length) {
    if (!swapOut.length || !swapIn.length) return stop(`The swap in ${where} has only one side. A swap needs what left and what arrived in the same transaction.`)
    const outKnown = swapOut.every(r => r.valueUsd !== null)
    const total = r2(outKnown ? swapOut.reduce((s, r) => s + (r.valueUsd ?? 0), 0) : swapIn.reduce((s, r) => s + (r.valueUsd ?? 0), 0))
    const outParts = allocate(total, swapOut.map(r => r.valueUsd ?? units(r)))
    const inParts = allocate(total, swapIn.map(r => r.valueUsd ?? units(r)))
    swapOut.forEach((r, i) => lines.push({ kind: 'proceeds', rowIds: [r.id], companyId: holdingOf(r)!, units: units(r), gross: outParts[i], inKind: outParts[i], memo: `Swapped ${sym(r)} out` }))
    swapIn.forEach((r, i) => {
      lines.push({ kind: 'investment', rowIds: [r.id], companyId: holdingOf(r)!, units: units(r), cost: inParts[i], inKind: inParts[i], fee: 0, memo: `Swapped into ${sym(r)}` })
      if (acquisitionIndex < 0 || inParts[i] > (lines[acquisitionIndex] as any).cost) acquisitionIndex = lines.length - 1
    })
  }

  for (const r of moves) {
    const v = r2(r.valueUsd ?? 0)
    if (r.classification === 'buy') {
      if (r.direction !== 'in') return stop(`A buy in ${where} is a movement out. A buy brings tokens in; tokens leaving are a sell or a swap.`)
      lines.push({ kind: 'investment', rowIds: [r.id], companyId: holdingOf(r)!, units: units(r), cost: v, inKind: 0, fee: 0, memo: `Bought ${sym(r)}` })
      if (acquisitionIndex < 0) acquisitionIndex = lines.length - 1
    } else if (r.classification === 'sell') {
      if (r.direction !== 'out') return stop(`A sell in ${where} is a movement in. A sell sends tokens out.`)
      lines.push({ kind: 'proceeds', rowIds: [r.id], companyId: holdingOf(r)!, units: units(r), gross: v, inKind: 0, memo: `Sold ${sym(r)}` })
    } else if (r.classification === 'income') {
      if (r.direction !== 'in') return stop(`Income in ${where} is a movement out. Income arrives.`)
      const kind = (['staking', 'airdrop', 'other'].includes(r.incomeKind ?? '') ? r.incomeKind : 'staking') as 'staking' | 'airdrop' | 'other'
      lines.push({ kind: 'income', rowIds: [r.id], companyId: holdingOf(r)!, units: units(r), amount: v, incomeKind: kind, memo: `${kind === 'airdrop' ? 'Airdrop' : kind === 'staking' ? 'Staking reward' : 'Income'}: ${sym(r)}` })
    } else if (r.classification === 'transfer_external') {
      if (r.direction === 'in') return stop(`${sym(r)} arrived in ${where} from outside the fund. Classify it as a buy, income or a swap, or set it aside.`)
      if (!r.paysForCompanyId) return stop(`${sym(r)} left ${where} to someone outside the fund. Say which holding it paid for, or classify it as a sell.`)
      lines.push({ kind: 'proceeds', rowIds: [r.id], companyId: holdingOf(r)!, units: units(r), gross: v, inKind: v, memo: `Paid ${sym(r)} for ${name(r.paysForCompanyId)}` })
      lines.push({ kind: 'investment', rowIds: [r.id], companyId: r.paysForCompanyId, units: null, cost: v, inKind: v, fee: 0, memo: `Paid in ${sym(r)}` })
      if (acquisitionIndex < 0) acquisitionIndex = lines.length - 1
    } else if (r.classification === 'transfer_internal') {
      const other = r.counterparty ? ctx.ownAddresses.get(r.counterparty.toLowerCase()) ?? ctx.ownAddresses.get(r.counterparty) : undefined
      if (other !== undefined && other !== null && other !== wallet.vehicle) {
        return stop(`${sym(r)} moved between ${wallet.vehicle} and ${other}, two entities. Book that transfer between the entities by hand, then set these rows aside.`)
      }
    }
  }

  // Gas.
  for (const f of fees) {
    const v = r2(f.valueUsd ?? 0)
    const acq = acquisitionIndex >= 0 ? lines[acquisitionIndex] : null
    if (acq && acq.kind === 'investment' && v > 0) {
      // Capitalised into what was acquired, paid in kind with the gas token.
      acq.fee = r2(acq.fee + v)
      acq.inKind = r2(acq.inKind + v)
      lines.push({ kind: 'proceeds', rowIds: [f.id], companyId: holdingOf(f)!, units: units(f), gross: v, inKind: v, memo: `Gas paid in ${sym(f)}` })
    } else {
      // Nothing acquired: the gas token's units are written off at their basis.
      lines.push({ kind: 'proceeds', rowIds: [f.id], companyId: holdingOf(f)!, units: units(f), gross: 0, inKind: 0, memo: `Gas paid in ${sym(f)}, written off` })
    }
  }

  if (lines.length === 0) return { ...base, noEntry: true }
  return { ...base, lines }
}
