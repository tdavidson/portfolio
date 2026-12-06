// How often the daily tick stores token prices for a fund (fund_settings.token_price_cadence).
// The tick runs every day; this decides whether yesterday is a pricing day. Prices can always be
// fetched for any date on demand as well (prices.ts priceTokensOn), whatever the schedule.

export const PRICE_CADENCES = ['on_demand', 'daily', 'weekly', 'month_end', 'quarter_end', 'year_end'] as const
export type PriceCadence = (typeof PRICE_CADENCES)[number]

export const CADENCE_LABEL: Record<PriceCadence, string> = {
  on_demand: 'Only on demand',
  daily: 'Every day',
  weekly: 'Weekly',
  month_end: 'Each month end',
  quarter_end: 'Each quarter end',
  year_end: 'Each year end',
}

export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

/** Read a stored cadence, defaulting to daily (what the tick did before there was a setting). */
export function parseCadence(v: unknown): PriceCadence {
  return (PRICE_CADENCES as readonly unknown[]).includes(v) ? (v as PriceCadence) : 'daily'
}

/** Is `date` (YYYY-MM-DD, a day that has ended in UTC) a day this cadence prices? weekday: 0 = Sunday. */
export function cadenceDue(cadence: PriceCadence, weekday: number | null | undefined, date: string): boolean {
  const d = new Date(`${date}T00:00:00Z`)
  const next = new Date(d.getTime() + 86_400_000)
  const monthEnd = next.getUTCDate() === 1
  switch (cadence) {
    case 'on_demand': return false
    case 'daily': return true
    case 'weekly': return d.getUTCDay() === (Number.isInteger(weekday) ? weekday : 5)
    case 'month_end': return monthEnd
    case 'quarter_end': return monthEnd && [2, 5, 8, 11].includes(d.getUTCMonth())
    case 'year_end': return monthEnd && d.getUTCMonth() === 11
  }
}
