export interface InvestmentRoundSummary {
  roundName: string
  date: string | null
  investmentCost: number
  sharesAcquired: number
  sharePrice: number | null
  currentSharePrice: number | null
  currentValue: number
  interestConverted: number
  unrealizedValueChange: number
  costBasisExited: number
  totalRealized: number
  totalEscrow: number
  /** Escrow still outstanding after all recorded escrow receipts. */
  escrowOutstanding: number
  proceedsDate: string | null
  grossIrr: number | null
}

export interface CompanyInvestmentSummary {
  totalInvested: number
  /**
   * Cost basis that arrived as INCOME rather than as capital the fund deployed — a staking
   * reward, an airdrop, a stock dividend, recognised at fair value on receipt.
   *
   * Kept out of `totalInvested` deliberately. It is real basis, so the schedule of investments
   * adds it to cost and a later sale nets against it rather than reporting the whole proceeds
   * as gain. But it is not a cheque the fund wrote, so folding it into invested capital would
   * understate every MOIC by treating a windfall as a contribution.
   */
  totalIncomeBasis: number
  totalShares: number
  /** Cash (and escrow) realized: proceeds less the part a linked in-kind receipt carries on. */
  totalRealized: number
  /**
   * Proceeds paid in an asset that a linked receipt now carries as a holding (stock from an
   * acquisition, tokens or stablecoins a fund returned). Credited to this holding's MOIC and IRR,
   * but left out of totalRealized so the fund's totals count that value once, in the holding that
   * received it.
   */
  totalRealizedInKind: number
  /**
   * Basis carried in from an exit paid in kind (a linked receipt). Part of the position's cost
   * (fair value, a later sale's basis) and of its own MOIC, but not invested capital: no new money
   * went in, and the exited holding already counts what was invested.
   */
  totalRolledInBasis: number
  /** Income recognised on the position — cash and in kind — since inception. */
  totalIncome: number
  totalWrittenOff: number
  latestSharePrice: number | null
  unrealizedValue: number
  fmv: number
  moic: number | null
  grossIrr: number | null
  rounds: InvestmentRoundSummary[]
}
