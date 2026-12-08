import puppeteer from 'puppeteer-core'
import { pdfFontCss, PDF_SANS, PDF_DISPLAY } from '@/lib/pdf-fonts'
import { displayFontOf } from '@/lib/theme'
import { sanitizeLetterHtml } from '@/lib/sanitize'
import { investorText } from '@/lib/lp-letters/internal'
import { lpRatios } from '@/lib/lp-metrics'
import { currentLiveReport } from '@/lib/accounting/live-report-cache'
import { footerWithoutDate, formatAsOf, reportedThrough } from '@/lib/report-card-footer'
import { linkedLiveRows } from '@/lib/fund-connections'
import { documentLetterhead, contactBlock } from '@/lib/vehicle-letterhead'
import { letterPdfFileName, snapshotPdfFileName } from '@/lib/lps/attachment-names'
import { chartsOf, hasStructuredContent, letterDocument, type LetterDocument } from '@/lib/lp-letters/document'
import { chartBytes, chartDataUris } from '@/lib/lp-letters/charts'

// Shared LP investor-report rendering: HTML template + PDF rendering, used by the
// GP batch export (zip of PDFs), the LP portal (single download), and the admin
// "view as LP" preview. One source of truth for the report layout.

// ---------------------------------------------------------------------------
// Chrome config
// ---------------------------------------------------------------------------

// On Vercel, @sparticuz/chromium unpacks its binary to /tmp/chromium on first use, and it treats
// "the file exists" as "it is ready". Two renders starting together on one instance (Fluid compute
// serves concurrent requests from one instance; a link clicked twice; a batch) could both ask for
// it: the second saw the half-written file and spawning it failed with ETXTBSY ("text file busy"),
// which the report link answered as "This document could not be generated". So the unpack runs at
// most once per instance, every caller awaiting the same promise, and a launch that still meets a
// busy binary waits briefly and tries again.
let chromeConfig: Promise<{ executablePath: string; args: string[] }> | null = null

export function getChromeConfig(): Promise<{ executablePath: string; args: string[] }> {
  if (!chromeConfig) {
    chromeConfig = loadChromeConfig()
    // A failed unpack is not remembered: the next render tries again.
    chromeConfig.catch(() => { chromeConfig = null })
  }
  return chromeConfig
}

async function loadChromeConfig(): Promise<{ executablePath: string; args: string[] }> {
  if (process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.VERCEL) {
    const chromium = (await import('@sparticuz/chromium')).default
    return { executablePath: await chromium.executablePath(), args: chromium.args }
  }
  const fs = await import('fs')
  const candidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium-browser',
    '/usr/bin/chromium',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  ]
  const found = candidates.find(p => fs.existsSync(p))
  if (!found) throw new Error('Chrome not found locally.')
  return {
    executablePath: process.env.CHROME_EXECUTABLE_PATH || found,
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  }
}

/** The binary is still being written (another process or instance unpacking it): worth a retry. */
export function isBusyBinary(e: unknown): boolean {
  return (e as { code?: string } | null)?.code === 'ETXTBSY' || /ETXTBSY/.test(String((e as Error)?.message ?? ''))
}

/**
 * Headless Chromium for one render, through the shared config. Every PDF path launches through
 * here. A busy binary (ETXTBSY) is retried a few times with a short wait; any other failure throws.
 */
export async function launchBrowser(
  viewport: { width: number; height: number; deviceScaleFactor?: number } = { width: 1024, height: 1400 },
  opts: { attempts?: number; waitMs?: number } = {},
): Promise<import('puppeteer-core').Browser> {
  const attempts = opts.attempts ?? 4
  const waitMs = opts.waitMs ?? 300
  for (let i = 1; ; i++) {
    try {
      const chrome = await getChromeConfig()
      return await puppeteer.launch({ args: chrome.args, defaultViewport: viewport, executablePath: chrome.executablePath, headless: true })
    } catch (e) {
      if (i >= attempts || !isBusyBinary(e)) throw e
      await new Promise(r => setTimeout(r, waitMs * i))
    }
  }
}

// ---------------------------------------------------------------------------
// Formatting helpers (mirroring client-side currency-context)
// ---------------------------------------------------------------------------

function getCurrencySymbol(currency: string): string {
  const symbols: Record<string, string> = {
    USD: '$', EUR: '€', GBP: '£', CHF: 'CHF ', CAD: 'C$', AUD: 'A$',
    JPY: '¥', CNY: '¥', INR: '₹', SGD: 'S$', HKD: 'HK$', SEK: 'kr ',
    NOK: 'kr ', DKK: 'kr ', NZD: 'NZ$', BRL: 'R$', ZAR: 'R', ILS: '₪', KRW: '₩',
  }
  return symbols[currency] || '$'
}

function noNegZero(v: number): number {
  if (Object.is(v, -0)) return 0
  if (v < 0 && v > -0.5) return 0
  return v
}

/** Negative money in accounting parentheses, as on every other surface. */
function accounting(v: number, s: string): string {
  return v < 0 ? `(${s})` : s
}

function fmtCurrency(value: number | null, currency: string): string {
  if (value == null) return '—'
  const v = noNegZero(value)
  const symbol = getCurrencySymbol(currency)
  const a = Math.abs(v)
  if (a >= 1_000_000) return accounting(v, `${symbol}${(a / 1_000_000).toFixed(1)}M`)
  if (a >= 1_000) return accounting(v, `${symbol}${(a / 1_000).toFixed(0)}K`)
  return v.toLocaleString('en-US', { style: 'currency', currency, currencySign: 'accounting', maximumFractionDigits: 0 })
}

function fmtCurrencyFull(value: number | null, currency: string): string {
  if (value == null) return '—'
  return noNegZero(value).toLocaleString('en-US', { style: 'currency', currency, currencySign: 'accounting', maximumFractionDigits: 0 })
}

function fmtMoic(val: number | null): string {
  if (val == null) return '—'
  return `${val.toFixed(2)}x`
}

function fmtPct(val: number | null): string {
  if (val == null) return '—'
  return `${(val * 100).toFixed(1)}%`
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

// ---------------------------------------------------------------------------
// Data types
// ---------------------------------------------------------------------------

export interface InvestmentRow {
  id: string
  entity_id: string
  portfolio_group: string
  commitment: number | null
  total_value: number | null
  nav: number | null
  called_capital: number | null
  paid_in_capital: number | null
  distributions: number | null
  /** Called but not yet funded (receivable). Present only on live-sourced rows; snapshots omit it. */
  receivable?: number | null
  /** When the position is held through a GP/associate entity, its name — so the statement
   *  shows the LP invested VIA that entity, not directly in the fund. Live rows only. */
  lookThroughVia?: string | null
  irr: number | null
  lp_entities: {
    id: string
    entity_name: string
    investor_id: string
    lp_investors: { id: string; name: string }
  }
}

export interface ComputedRow {
  id: string
  entityName: string
  portfolioGroup: string
  /** GP/associate entity the position is held through, if any. */
  lookThroughVia: string | null
  commitment: number
  paidInCapital: number | null
  distributions: number | null
  nav: number | null
  totalValue: number | null
  receivable: number | null
  pctFunded: number | null
  dpi: number | null
  rvpi: number | null
  tvpi: number | null
  irr: number | null
}

export function computeRow(inv: InvestmentRow): ComputedRow {
  const commitment = Number(inv.commitment) || 0
  const paidInCapital = inv.paid_in_capital ?? inv.called_capital ?? null
  const distributions = inv.distributions ?? null
  const nav = inv.nav ?? null
  const totalValue = inv.total_value ?? (distributions == null || nav == null ? null : distributions + nav)
  const { pctFunded, dpi, rvpi, tvpi } = lpRatios({ commitment, paidIn: paidInCapital, distributions, nav })
  return {
    id: inv.id,
    entityName: inv.lp_entities?.entity_name ?? '',
    portfolioGroup: inv.portfolio_group,
    lookThroughVia: inv.lookThroughVia ?? null,
    commitment, paidInCapital, distributions, nav, totalValue,
    receivable: inv.receivable ?? null,
    pctFunded, dpi, rvpi, tvpi,
    irr: inv.irr != null ? Number(inv.irr) : null,
  }
}

export function computeTotals(rows: ComputedRow[]) {
  const sum = (field: 'paidInCapital' | 'distributions' | 'nav') => rows.some(r => r[field] == null) ? null : rows.reduce((n, r) => n + r[field]!, 0)
  const c = rows.reduce((n, r) => n + r.commitment, 0), p = sum('paidInCapital'), d = sum('distributions'), n = sum('nav')
  const { pctFunded, dpi, rvpi, tvpi } = lpRatios({ commitment: c, paidIn: p, distributions: d, nav: n })
  return { commitment: c, paidInCapital: p, distributions: d, nav: n, totalValue: d == null || n == null ? null : d + n, pctFunded, dpi, rvpi, tvpi }
}

// ---------------------------------------------------------------------------
// HTML template (inline styles — no external CSS needed)
// ---------------------------------------------------------------------------

export function buildReportHtml(opts: {
  investorName: string
  rows: ComputedRow[]
  totals: ReturnType<typeof computeTotals>
  excludedGroupNames: string[]
  fundName: string
  fundLogo: string | null
  fundAddress: string | null
  description: string | null
  footerNote: string | null
  asOfFormatted: string | null
  currency: string
  /** Fund's display face (FundTheme.displayFont). Absent = Newsreader. */
  displayFont?: string | null
}): string {
  const { investorName, rows, totals, excludedGroupNames, fundName, fundLogo, fundAddress, description, footerNote, asOfFormatted, currency, displayFont } = opts
  const fmt = (v: number | null) => esc(fmtCurrency(v, currency))
  const fmtF = (v: number | null) => esc(fmtCurrencyFull(v, currency))

  const summaryText = totals.paidInCapital != null && totals.paidInCapital > 0
    ? totals.distributions != null && totals.distributions > 0
      ? `You have invested <strong>${fmtF(totals.paidInCapital)}</strong>. So far you have received <strong>${fmtF(totals.distributions)}</strong> back, and your current investments are valued at <strong>${fmtF(totals.nav)}</strong>.`
      : `You have invested <strong>${fmtF(totals.paidInCapital)}</strong>, and your current investments are valued at <strong>${fmtF(totals.nav)}</strong>.`
    : ''

  const capitalRows = rows.map(r => `
    <tr style="border-bottom:1px solid #e5e5e5;">
      <td style="padding:5px 8px 5px 5px;max-width:0;overflow:hidden;text-overflow:ellipsis;">${esc(r.entityName)}</td>
      <td style="padding:5px 5px 5px 8px;">${esc(r.portfolioGroup)}${r.lookThroughVia ? `<span style="color:#888;"> · via ${esc(r.lookThroughVia)}</span>` : ''}</td>
      <td style="padding:5px;text-align:right;font-variant-numeric:tabular-nums;">${fmt(r.commitment)}</td>
      <td style="padding:5px;text-align:right;font-variant-numeric:tabular-nums;">${fmt(r.paidInCapital)}</td>
      <td style="padding:5px;text-align:right;font-variant-numeric:tabular-nums;">${fmt(r.distributions)}</td>
      <td style="padding:5px;text-align:right;font-variant-numeric:tabular-nums;">${fmt(r.nav)}</td>
      <td style="padding:5px;text-align:right;font-variant-numeric:tabular-nums;">${fmt(r.totalValue)}</td>
    </tr>`).join('')

  const perfRows = rows.map(r => `
    <tr style="border-bottom:1px solid #e5e5e5;">
      <td style="padding:5px 8px 5px 5px;max-width:0;overflow:hidden;text-overflow:ellipsis;">${esc(r.entityName)}</td>
      <td style="padding:5px 5px 5px 8px;">${esc(r.portfolioGroup)}${r.lookThroughVia ? `<span style="color:#888;"> · via ${esc(r.lookThroughVia)}</span>` : ''}</td>
      <td style="padding:5px;text-align:right;font-variant-numeric:tabular-nums;">${esc(fmtPct(r.pctFunded))}</td>
      <td style="padding:5px;text-align:right;font-variant-numeric:tabular-nums;">${esc(fmtMoic(r.dpi))}</td>
      <td style="padding:5px;text-align:right;font-variant-numeric:tabular-nums;">${esc(fmtMoic(r.rvpi))}</td>
      <td style="padding:5px;text-align:right;font-variant-numeric:tabular-nums;">${esc(fmtMoic(r.tvpi))}</td>
      <td style="padding:5px;text-align:right;font-variant-numeric:tabular-nums;">${esc(fmtPct(r.irr))}</td>
    </tr>`).join('')

  // Called-but-unfunded (receivable) table — only when some vehicle has one. Its own table so it
  // never muddles the paid-in figures above.
  const unfundedList = rows.filter(r => (r.receivable ?? 0) > 0.005)
  const unfundedTotal = unfundedList.reduce((s, r) => s + (r.receivable ?? 0), 0)
  const unfundedTable = unfundedList.length === 0 ? '' : `
    <h3 style="font-size:10px;font-weight:600;color:#888;text-transform:uppercase;letter-spacing:0.05em;margin-bottom:6px;">Called, Not Yet Funded</h3>
    <table style="margin-bottom:20px;">
      <colgroup><col style="width:19.75%"><col style="width:50.25%"><col style="width:30%"></colgroup>
      <thead>
        <tr style="border-bottom:2px solid #ccc;">
          <th style="text-align:left;padding:5px 8px 5px 5px;">Entity</th>
          <th style="text-align:left;padding:5px 5px 5px 8px;">Investment</th>
          <th style="text-align:right;padding:5px;">Unfunded (Called)</th>
        </tr>
      </thead>
      <tbody>${unfundedList.map(r => `
        <tr style="border-bottom:1px solid #e5e5e5;">
          <td style="padding:5px 8px 5px 5px;max-width:0;overflow:hidden;text-overflow:ellipsis;">${esc(r.entityName)}</td>
          <td style="padding:5px 5px 5px 8px;">${esc(r.portfolioGroup)}</td>
          <td style="padding:5px;text-align:right;font-variant-numeric:tabular-nums;">${fmt(r.receivable ?? 0)}</td>
        </tr>`).join('')}</tbody>
      <tfoot>
        <tr style="border-top:2px solid #ccc;font-weight:600;">
          <td style="padding:5px;" colspan="2">Total</td>
          <td style="padding:5px;text-align:right;font-variant-numeric:tabular-nums;">${fmt(unfundedTotal)}</td>
        </tr>
      </tfoot>
    </table>`

  const excludedNote = excludedGroupNames.length > 0
    ? `<p style="font-size:9px;color:#888;margin-top:12px;">Note: ${esc(excludedGroupNames.join(', '))} ${excludedGroupNames.length === 1 ? 'is' : 'are'} excluded from this investor report.</p>`
    : ''

  const definitions = `% Funded = Paid-In Capital / Commitment &bull; DPI = Distributions / Paid-In Capital &bull; RVPI = Net Asset Balance / Paid-In Capital &bull; TVPI = DPI + RVPI &bull; IRR = Internal Rate of Return. All data is reported net of expenses, including estimated carried interest.`
  const custom = footerWithoutDate(footerNote)
  const footer = `${asOfFormatted ? `As of ${esc(asOfFormatted)}. ` : ''}${custom ? esc(custom) : definitions}`

  const colgroup = `<colgroup>
    <col style="width:19.75%"><col style="width:27.75%">
    <col style="width:10.5%"><col style="width:10.5%"><col style="width:10.5%"><col style="width:10.5%"><col style="width:10.5%">
  </colgroup>`

  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><style>${pdfFontCss(displayFont)}
  * { margin:0; padding:0; box-sizing:border-box; }
  body { font-family: ${PDF_SANS}; font-size:12px; color:#111; line-height:1.4; }
  table { width:100%; border-collapse:collapse; table-layout:fixed; font-size:11px; }
  th { font-weight:600; }
  strong { font-weight:600; }
</style></head><body>
  <div style="padding:0;">
    <!-- Fund Header -->
    <div style="display:flex;align-items:flex-start;justify-content:space-between;margin-bottom:32px;">
      <div style="flex-shrink:0;">
        ${fundLogo ? `<img src="${fundLogo}" style="height:40px;width:auto;object-fit:contain;" />` : ''}
      </div>
      <div style="text-align:right;margin-left:40%;">
        <h2 style="font-family:${PDF_DISPLAY};font-size:17px;font-weight:400;letter-spacing:-0.01em;">${esc(fundName)}</h2>
        ${fundAddress ? `<p style="font-size:11px;color:#888;white-space:pre-line;line-height:1.3;margin-top:2px;">${esc(fundAddress)}</p>` : ''}
      </div>
    </div>

    ${description ? `<p style="font-size:11px;color:#888;white-space:pre-line;line-height:1.5;margin-bottom:40px;">${esc(description)}</p>` : '<div style="margin-bottom:24px;"></div>'}

    <!-- Investor Header -->
    <h1 style="font-family:${PDF_DISPLAY};font-size:22px;font-weight:400;letter-spacing:-0.01em;margin-bottom:12px;">${esc(investorName)}</h1>

    ${summaryText ? `<p style="font-size:11px;line-height:1.5;margin-bottom:20px;">${summaryText}</p>` : ''}

    ${rows.length > 0 ? `
    <!-- Capital Summary -->
    <h3 style="font-size:10px;font-weight:600;color:#888;text-transform:uppercase;letter-spacing:0.05em;margin-bottom:6px;">Capital Summary</h3>
    <table style="margin-bottom:20px;">
      ${colgroup}
      <thead>
        <tr style="border-bottom:2px solid #ccc;">
          <th style="text-align:left;padding:5px 8px 5px 5px;">Entity</th>
          <th style="text-align:left;padding:5px 5px 5px 8px;">Investment</th>
          <th style="text-align:right;padding:5px;">Commitment</th>
          <th style="text-align:right;padding:5px;">Paid-in Capital</th>
          <th style="text-align:right;padding:5px;">Distributions</th>
          <th style="text-align:right;padding:5px;">Net Asset Balance</th>
          <th style="text-align:right;padding:5px;">Total Value</th>
        </tr>
      </thead>
      <tbody>${capitalRows}</tbody>
      <tfoot>
        <tr style="border-top:2px solid #ccc;font-weight:600;">
          <td style="padding:5px;" colspan="2">Total</td>
          <td style="padding:5px;text-align:right;font-variant-numeric:tabular-nums;">${fmt(totals.commitment)}</td>
          <td style="padding:5px;text-align:right;font-variant-numeric:tabular-nums;">${fmt(totals.paidInCapital)}</td>
          <td style="padding:5px;text-align:right;font-variant-numeric:tabular-nums;">${fmt(totals.distributions)}</td>
          <td style="padding:5px;text-align:right;font-variant-numeric:tabular-nums;">${fmt(totals.nav)}</td>
          <td style="padding:5px;text-align:right;font-variant-numeric:tabular-nums;">${fmt(totals.totalValue)}</td>
        </tr>
      </tfoot>
    </table>

    <!-- Performance Metrics -->
    <h3 style="font-size:10px;font-weight:600;color:#888;text-transform:uppercase;letter-spacing:0.05em;margin-bottom:6px;">Performance Metrics</h3>
    <table style="margin-bottom:20px;">
      ${colgroup}
      <thead>
        <tr style="border-bottom:2px solid #ccc;">
          <th style="text-align:left;padding:5px 8px 5px 5px;">Entity</th>
          <th style="text-align:left;padding:5px 5px 5px 8px;">Investment</th>
          <th style="text-align:right;padding:5px;">% Funded</th>
          <th style="text-align:right;padding:5px;">DPI</th>
          <th style="text-align:right;padding:5px;">RVPI</th>
          <th style="text-align:right;padding:5px;">TVPI</th>
          <th style="text-align:right;padding:5px;">IRR</th>
        </tr>
      </thead>
      <tbody>${perfRows}</tbody>
      <tfoot>
        <tr style="border-top:2px solid #ccc;font-weight:600;">
          <td style="padding:5px;" colspan="2">Total</td>
          <td style="padding:5px;text-align:right;font-variant-numeric:tabular-nums;">${esc(fmtPct(totals.pctFunded))}</td>
          <td style="padding:5px;text-align:right;font-variant-numeric:tabular-nums;">${esc(fmtMoic(totals.dpi))}</td>
          <td style="padding:5px;text-align:right;font-variant-numeric:tabular-nums;">${esc(fmtMoic(totals.rvpi))}</td>
          <td style="padding:5px;text-align:right;font-variant-numeric:tabular-nums;">${esc(fmtMoic(totals.tvpi))}</td>
          <td style="padding:5px;"></td>
        </tr>
      </tfoot>
    </table>
    ${unfundedTable}
    ` : '<p style="font-size:11px;color:#888;">No investments found for this investor in this snapshot.</p>'}

    ${excludedNote}
  </div>

  <!-- Footer -->
  <div style="position:fixed;bottom:0;left:0;right:0;padding:8px 0;border-top:1px solid #e5e5e5;background:white;font-size:9px;color:#888;">
    ${footer}
  </div>
</body></html>`
}

// ---------------------------------------------------------------------------
// Concurrency pool (used by the batch export)
// ---------------------------------------------------------------------------

export async function runPool<T>(items: T[], concurrency: number, fn: (item: T) => Promise<void>): Promise<void> {
  let idx = 0
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (idx < items.length) {
      const i = idx++
      await fn(items[i])
    }
  })
  await Promise.all(workers)
}

// ---------------------------------------------------------------------------
// Render one HTML report to a single PDF (LP portal + preview single download)
// ---------------------------------------------------------------------------

export interface RenderPdfOptions {
  /** Honour the document's own @page rules (sizes, margins, named landscape pages) instead of
   *  letter with fixed margins. */
  cssPageSize?: boolean
  /** A page number at the foot of each page. */
  pageNumbers?: boolean
  /**
   * Refuse every request the page makes except inline data. For HTML a fund wrote itself (a stored
   * document template): with JavaScript off it cannot run code, and with this it cannot make the
   * server's browser fetch anything — an <img src> pointed at an internal address included.
   */
  offline?: boolean
}

export async function renderHtmlToPdf(html: string, opts: RenderPdfOptions = {}): Promise<Buffer> {
  const browser = await launchBrowser()
  try {
    const page = await browser.newPage()
    // These reports are static HTML — no script should ever run. Disabling JS
    // neutralizes any markup that slips past sanitization from executing inside
    // the (sandbox-less) render browser.
    await page.setJavaScriptEnabled(false)
    if (opts.offline) {
      await page.setRequestInterception(true)
      page.on('request', request => {
        if (request.url().startsWith('data:')) request.continue()
        else request.abort()
      })
    }
    await page.setContent(html, { waitUntil: 'load' })
    const pdf = await page.pdf({
      format: 'letter',
      margin: { top: '0.5in', right: '0.6in', bottom: '0.5in', left: '0.6in' },
      printBackground: true,
      ...(opts.cssPageSize ? { preferCSSPageSize: true } : {}),
      ...(opts.pageNumbers ? {
        displayHeaderFooter: true,
        headerTemplate: '<span></span>',
        footerTemplate: '<div style="width:100%;font-size:8px;text-align:right;padding-right:0.6in;color:#76756f;"><span class="pageNumber"></span></div>',
      } : {}),
    })
    return Buffer.from(pdf)
  } finally {
    await browser.close()
  }
}

/**
 * An SVG drawn on the server (a letter's fund chart) as a PNG at twice its size, for Word and
 * the PDF. Offline and without JavaScript, like every render here.
 */
export async function renderSvgToPng(svg: string, size: { width: number; height: number }): Promise<Buffer> {
  const browser = await launchBrowser({ width: size.width, height: size.height, deviceScaleFactor: 2 })
  try {
    const page = await browser.newPage()
    await page.setJavaScriptEnabled(false)
    await page.setRequestInterception(true)
    page.on('request', request => {
      if (request.url().startsWith('data:') || request.url() === 'about:blank') request.continue()
      else request.abort()
    })
    await page.setContent(`<!DOCTYPE html><html><head><meta charset="utf-8"><style>${pdfFontCss()} html,body{margin:0;padding:0;background:#fff}</style></head><body>${svg}</body></html>`, { waitUntil: 'load' })
    const png = await page.screenshot({ type: 'png', clip: { x: 0, y: 0, width: size.width, height: size.height } })
    return Buffer.from(png)
  } finally {
    await browser.close()
  }
}

/**
 * Fetch one investor's report data (scoped to the given investorIds within a
 * fund + snapshot) and render it to a single PDF. The CALLER is responsible for
 * authorization (LP via resolveLpAccess, or admin via fund membership).
 */
export async function generateInvestorReportPdf(
  admin: any,
  opts: { fundId: string; snapshotId: string; investorIds: string[]; excludedGroups?: string[] },
): Promise<{ pdf: Buffer; fileName: string } | null> {
  const { fundId, snapshotId, investorIds } = opts
  if (investorIds.length === 0) return null

  const [snapRes, fundRes, settingsRes, investorsRes, investmentsRes] = await Promise.all([
    admin.from('lp_snapshots').select('id, name, as_of_date, description, footer_note').eq('id', snapshotId).eq('fund_id', fundId).maybeSingle(),
    admin.from('funds').select('name, logo_url, address').eq('id', fundId).maybeSingle(),
    admin.from('fund_settings').select('currency, theme').eq('fund_id', fundId).maybeSingle(),
    admin.from('lp_investors').select('id, name').eq('fund_id', fundId).in('id', investorIds),
    admin.from('lp_investments').select('id, entity_id, portfolio_group, commitment, total_value, nav, called_capital, paid_in_capital, distributions, irr, lp_entities(id, entity_name, investor_id, lp_investors(id, name))').eq('snapshot_id', snapshotId),
  ])

  const snapshot = snapRes.data
  if (!snapshot) return null

  const investorSet = new Set(investorIds)
  const all = (investmentsRes.data ?? []) as unknown as InvestmentRow[]
  const investments = all.filter(inv => investorSet.has(inv.lp_entities?.lp_investors?.id))

  const safeExcluded = new Set((opts.excludedGroups ?? []).map(g => String(g)))
  const excludedGroupNames: string[] = []
  let filtered = investments
  if (safeExcluded.size > 0) {
    for (const inv of investments) {
      if (safeExcluded.has(inv.portfolio_group) && Number(inv.commitment) > 0 && !excludedGroupNames.includes(inv.portfolio_group)) {
        excludedGroupNames.push(inv.portfolio_group)
      }
    }
    filtered = investments.filter(inv => !safeExcluded.has(inv.portfolio_group))
  }

  const rows = filtered.map(computeRow)
  const totals = computeTotals(rows)

  const investorsList = (investorsRes.data ?? []) as { id: string; name: string }[]
  const names = investorIds.map(id => investorsList.find(i => i.id === id)?.name).filter(Boolean) as string[]
  const investorName = names.length === 1 ? names[0] : (names[0] ?? 'Investor Report')

  const fund = fundRes.data
  // A vehicle's letterhead when every vehicle on the report shares it (lib/vehicle-letterhead.ts).
  const letterhead = await documentLetterhead(admin, fundId, fund, filtered.map(inv => inv.portfolio_group))
  const currency = settingsRes.data?.currency || 'USD'
  const asOfFormatted = snapshot.as_of_date
    ? new Date(snapshot.as_of_date + 'T00:00:00').toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })
    : null

  const html = buildReportHtml({
    investorName, rows, totals, excludedGroupNames,
    fundName: letterhead.name, fundLogo: letterhead.logo, fundAddress: contactBlock(letterhead),
    description: snapshot.description, footerNote: snapshot.footer_note, asOfFormatted, currency,
    displayFont: displayFontOf(settingsRes.data?.theme),
  })

  const pdf = await renderHtmlToPdf(html)
  return { pdf, fileName: snapshotPdfFileName(investorName, snapshot.name) }
}

/**
 * One investor's capital statement rendered from the LIVE report (derived, as-of-today) instead
 * of a frozen snapshot — the portal's live statement. Same layout as generateInvestorReportPdf;
 * only the data source differs. Header/footer come from the fund-level report settings, and the
 * "as of" is the most recent data date across the investor's vehicles. Caller authorizes access.
 */
export async function generateLiveInvestorReportPdf(
  admin: any,
  /** `groups`: only these vehicles (a member scoped to some entities); absent or null = all.
   *  `omit`: positions to leave out, by vehicle → LP entity ids (a carry recipient's, for a caller
   *  without gp_economics; lib/access/carry-visibility.ts).
   *  `includeConnected`: add the investor's positions in connected funds (lib/fund-connections) —
   *  the GP's report card does; the LP portal's statement does not yet. */
  opts: { fundId: string; investorIds: string[]; groups?: string[] | null; omit?: Map<string, Set<string>>; includeConnected?: boolean },
): Promise<{ pdf: Buffer; fileName: string } | null> {
  const { fundId, investorIds } = opts
  if (investorIds.length === 0) return null

  // The investor's entities, to pick their rows out of the stored whole-fund report.
  const entsRes = await admin.from('lp_entities').select('id, entity_name, investor_id').eq('fund_id', fundId)
  const entInfo = new Map<string, { entity_name: string; investor_id: string }>(
    ((entsRes.data as any[]) ?? []).map(e => [e.id, { entity_name: e.entity_name, investor_id: e.investor_id }])
  )
  const investorSet = new Set(investorIds)

  const [report, fundRes, settingsRes, investorsRes] = await Promise.all([
    // The stored whole-fund report while it is current (live-report-cache); rows are filtered below.
    currentLiveReport(admin, fundId),
    admin.from('funds').select('name, logo_url, address').eq('id', fundId).maybeSingle(),
    admin.from('fund_settings').select('currency, lp_report_description, lp_report_footer, theme').eq('fund_id', fundId).maybeSingle(),
    admin.from('lp_investors').select('id, name').eq('fund_id', fundId).in('id', investorIds),
  ])

  const mine = report.rows.filter((r: any) =>
    investorSet.has(entInfo.get(r.entity_id)?.investor_id ?? '') && (opts.groups == null || opts.groups.includes(r.portfolio_group))
    && !opts.omit?.get(r.portfolio_group)?.has(r.entity_id))

  // The LP's positions in connected funds, through pairs both funds' admins approved
  // (lib/fund-connections). Only for a caller who sees every entity: one scoped to some sees those.
  const linked = opts.includeConnected && opts.groups == null
    ? await linkedLiveRows(admin, { fundId, investorIds, omitCarryRecipients: !!opts.omit })
    : { rows: [] }
  for (const l of linked.rows) entInfo.set(`${l.fundId}:${l.row.entity_id}`, { entity_name: l.entityName, investor_id: l.investorId })
  mine.push(...linked.rows.map(l => ({ ...l.row, entity_id: `${l.fundId}:${l.row.entity_id}` })))
  if (mine.length === 0) return null

  const invRows: InvestmentRow[] = mine.map((r: any, i: number) => {
    const info = entInfo.get(r.entity_id)
    return {
      id: `${r.entity_id}-${r.portfolio_group}-${i}`,
      entity_id: r.entity_id,
      portfolio_group: r.portfolio_group,
      commitment: r.commitment, total_value: r.total_value, nav: r.nav,
      called_capital: r.called_capital, paid_in_capital: r.paid_in_capital,
      distributions: r.distributions, receivable: r.receivable, irr: r.irr,
      lookThroughVia: r.lookThroughVia ?? null,
      lp_entities: { id: r.entity_id, entity_name: info?.entity_name ?? r.entity_id, investor_id: info?.investor_id ?? '', lp_investors: { id: info?.investor_id ?? '', name: '' } },
    }
  })
  const rows = invRows.map(computeRow)
  const totals = computeTotals(rows)

  const investorsList = (investorsRes.data ?? []) as { id: string; name: string }[]
  const investorName = investorsList[0]?.name ?? 'Investor Report'

  const fund = fundRes.data
  const letterhead = await documentLetterhead(admin, fundId, fund, mine.map((r: any) => r.portfolio_group as string))
  const currency = settingsRes.data?.currency || 'USD'

  // "As of" = the latest date this investor's own figures are reported through.
  const asOfFormatted = formatAsOf(reportedThrough(mine) ?? report.asOf)

  const html = buildReportHtml({
    investorName, rows, totals, excludedGroupNames: [],
    fundName: letterhead.name, fundLogo: letterhead.logo, fundAddress: contactBlock(letterhead),
    description: settingsRes.data?.lp_report_description ?? null, footerNote: settingsRes.data?.lp_report_footer ?? null,
    asOfFormatted, currency,
    displayFont: displayFontOf(settingsRes.data?.theme),
  })

  const pdf = await renderHtmlToPdf(html)
  const safeName = investorName.replace(/[^a-zA-Z0-9 _-]/g, '').trim() || 'Report'
  return { pdf, fileName: `${safeName} - Capital Statement.pdf` }
}

// ---------------------------------------------------------------------------
// LP letter PDF — shares the same fund header / footer chrome as the investor
// report above, so the two LP-facing PDFs look like one family. The body is the
// GP-authored letter (full_draft prose + the portfolio table HTML), matching
// what the LP sees in the portal web view.
// ---------------------------------------------------------------------------

export function buildLetterHtml(opts: {
  periodLabel: string
  fullDraft: string | null
  portfolioTableHtml: string | null
  fundName: string
  fundLogo: string | null
  fundAddress: string | null
  asOfFormatted: string | null
  /** Fund's display face (FundTheme.displayFont). Absent = Newsreader. */
  displayFont?: string | null
}): string {
  const { periodLabel, fullDraft, portfolioTableHtml, fundName, fundLogo, fundAddress, asOfFormatted, displayFont } = opts

  // Preserve the author's paragraph breaks; escape the prose itself.
  const draftHtml = fullDraft
    ? fullDraft
        .split(/\n{2,}/)
        .map(p => `<p style="font-size:11px;line-height:1.6;margin-bottom:12px;white-space:pre-wrap;">${esc(p.trim())}</p>`)
        .join('')
    : ''

  // GP-authored table HTML — scrub before embedding in the rendered page.
  const tableHtml = sanitizeLetterHtml(portfolioTableHtml) || ''

  const footer = `${asOfFormatted ? `As of ${esc(asOfFormatted)}. ` : ''}This letter is provided to limited partners for informational purposes. All figures are reported net of expenses, including estimated carried interest.`

  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><style>${pdfFontCss(displayFont)}
  * { margin:0; padding:0; box-sizing:border-box; }
  body { font-family: ${PDF_SANS}; font-size:12px; color:#111; line-height:1.4; }
  table { width:100%; border-collapse:collapse; font-size:11px; }
  th { font-weight:600; text-align:left; padding:5px 8px; border-bottom:2px solid #ccc; }
  td { padding:5px 8px; border-top:1px solid #e5e5e5; }
  strong { font-weight:600; }
</style></head><body>
  <div style="padding:0;">
    <!-- Fund Header (identical to the investor report) -->
    <div style="display:flex;align-items:flex-start;justify-content:space-between;margin-bottom:32px;">
      <div style="flex-shrink:0;">
        ${fundLogo ? `<img src="${fundLogo}" style="height:40px;width:auto;object-fit:contain;" />` : ''}
      </div>
      <div style="text-align:right;margin-left:40%;">
        <h2 style="font-family:${PDF_DISPLAY};font-size:17px;font-weight:400;letter-spacing:-0.01em;">${esc(fundName)}</h2>
        ${fundAddress ? `<p style="font-size:11px;color:#888;white-space:pre-line;line-height:1.3;margin-top:2px;">${esc(fundAddress)}</p>` : ''}
      </div>
    </div>

    <!-- Letter Header -->
    <h1 style="font-family:${PDF_DISPLAY};font-size:22px;font-weight:400;letter-spacing:-0.01em;margin-bottom:4px;">${esc(periodLabel)}</h1>
    ${asOfFormatted ? `<p style="font-size:11px;color:#888;margin-bottom:24px;">As of ${esc(asOfFormatted)}</p>` : '<div style="margin-bottom:24px;"></div>'}

    ${draftHtml}
    ${tableHtml ? `<div style="margin-top:20px;">${tableHtml}</div>` : ''}
    ${!draftHtml && !tableHtml ? '<p style="font-size:11px;color:#888;">This letter has no content.</p>' : ''}
  </div>

  <!-- Footer -->
  <div style="position:fixed;bottom:0;left:0;right:0;padding:8px 0;border-top:1px solid #e5e5e5;background:white;font-size:9px;color:#888;">
    ${footer}
  </div>
</body></html>`
}

/**
 * The built-in letter layout, for a letter with structured content: the letterhead, the title, each
 * section under its heading with its paragraphs, bullet lists and tables, the charts with their
 * captions, and page numbers. Everything it shows is inline (the logo and charts as data), so it
 * renders offline: the server's browser fetches nothing.
 */
export function buildDocumentLetterHtml(opts: {
  doc: LetterDocument
  fundName: string
  fundLogo: string | null
  fundAddress: string | null
  /** Each chart's image as a data URI, by chart id. A chart without one is left out. */
  charts: Map<string, string>
  displayFont?: string | null
}): string {
  const { doc, fundName, fundLogo, fundAddress, charts, displayFont } = opts
  const NUM = /^[-–(]?[$€£¥]?\s?[\d.,]+\s?(%|x|[KMB])?\)?$|^[-–—]$/
  const para = (t: string) => `<p>${esc(t).replace(/\n/g, '<br/>')}</p>`
  const body = doc.sections.map(s => {
    const parts: string[] = []
    if (s.heading) parts.push(s.kind === 'company' ? `<h3>${esc(s.heading)}</h3>` : `<h2>${esc(s.heading)}</h2>`)
    for (const b of s.blocks) {
      if (b.type === 'paragraph') parts.push(para(b.text))
      else if (b.type === 'bullets') parts.push(`<ul>${b.items.map(i => `<li>${esc(i)}</li>`).join('')}</ul>`)
      else if (b.type === 'table') {
        const td = (c: string) => `<td${NUM.test(c.trim()) ? ' class="num"' : ''}>${esc(c)}</td>`
        parts.push(`<table><thead><tr>${b.header.map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${b.rows.map(r => `<tr>${r.map(td).join('')}</tr>`).join('')}</tbody></table>`)
      } else {
        const src = charts.get(b.chart.id)
        // Only an image data URI reaches the src attribute.
        if (!src || !/^data:image\/(png|jpeg|svg\+xml);base64,[A-Za-z0-9+/]+=*$/.test(src)) continue
        parts.push(`<figure><img src="${src}" alt="${esc(b.chart.caption ?? 'Chart')}"/>${b.chart.caption ? `<figcaption>${esc(b.chart.caption)}</figcaption>` : ''}</figure>`)
      }
    }
    return `<section>${parts.join('')}</section>`
  }).join('')

  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><style>${pdfFontCss(displayFont)}
  * { margin:0; padding:0; box-sizing:border-box; }
  body { font-family: ${PDF_SANS}; font-size:11px; color:#111; line-height:1.55; }
  h1 { font-family:${PDF_DISPLAY}; font-size:22px; font-weight:400; letter-spacing:-0.01em; margin-bottom:20px; }
  h2 { font-family:${PDF_DISPLAY}; font-size:15px; font-weight:400; margin:22px 0 8px; break-after:avoid; }
  h3 { font-size:12px; font-weight:600; margin:16px 0 6px; break-after:avoid; }
  p { margin-bottom:10px; }
  ul { margin:0 0 10px 18px; }
  li { margin-bottom:4px; }
  table { width:100%; border-collapse:collapse; font-size:10px; margin:6px 0 14px; break-inside:avoid; }
  th { font-weight:600; text-align:left; padding:4px 6px; border-bottom:1.5px solid #bbb; }
  td { padding:4px 6px; border-top:1px solid #e5e5e5; font-variant-numeric: tabular-nums; }
  td.num { text-align:right; }
  figure { margin:10px 0 16px; text-align:center; break-inside:avoid; }
  figure img { max-width:100%; max-height:7in; }
  figcaption { font-size:9.5px; color:#555; font-style:italic; margin-top:4px; }
</style></head><body>
  <div style="display:flex;align-items:flex-start;justify-content:space-between;margin-bottom:28px;">
    <div style="flex-shrink:0;">${fundLogo ? `<img src="${fundLogo}" style="height:40px;width:auto;object-fit:contain;" />` : ''}</div>
    <div style="text-align:right;margin-left:40%;">
      <div style="font-family:${PDF_DISPLAY};font-size:17px;font-weight:400;letter-spacing:-0.01em;">${esc(fundName)}</div>
      ${fundAddress ? `<p style="font-size:10px;color:#888;white-space:pre-line;line-height:1.3;margin-top:2px;">${esc(fundAddress)}</p>` : ''}
    </div>
  </div>
  ${doc.title ? `<h1>${esc(doc.title)}</h1>` : ''}
  ${body || '<p style="color:#888;">This letter has no content.</p>'}
</body></html>`
}

/**
 * Fetch one shared LP letter and render it to a single PDF, using the same fund
 * chrome as the investor report. The CALLER is responsible for authorization
 * (LP via resolveLpAccess, or admin via fund membership).
 */
export async function generateLetterPdf(
  admin: any,
  opts: { fundId: string; letterId: string },
): Promise<{ pdf: Buffer; fileName: string } | null> {
  const { fundId, letterId } = opts

  const [letterRes, fundRes, settingsRes] = await Promise.all([
    admin.from('lp_letters').select('*').eq('id', letterId).eq('fund_id', fundId).maybeSingle(),
    admin.from('funds').select('name, logo_url, address').eq('id', fundId).maybeSingle(),
    admin.from('fund_settings').select('theme').eq('fund_id', fundId).maybeSingle(),
  ])

  const letter = letterRes.data
  if (!letter || letter.status === 'generating') return null

  const fund = fundRes.data
  // A letter written for one vehicle carries that vehicle's letterhead where it has one.
  const letterhead = await documentLetterhead(admin, fundId, fund, letter.portfolio_group ? [letter.portfolio_group] : [])

  // A letter with sections prints on the built-in letter layout; an older one as it always has.
  if (hasStructuredContent(letter)) {
    const charts = chartsOf(letter)
    const bytes = await chartBytes(admin, fundId, letter.id, charts)
    const html = buildDocumentLetterHtml({
      doc: letterDocument(letter),
      fundName: letterhead.name, fundLogo: letterhead.logo, fundAddress: contactBlock(letterhead),
      charts: chartDataUris(charts, bytes),
      displayFont: displayFontOf(settingsRes.data?.theme),
    })
    const pdf = await renderHtmlToPdf(html, { offline: true, pageNumbers: true })
    return { pdf, fileName: letterPdfFileName(fund?.name, letter.period_label) }
  }

  const html = buildLetterHtml({
    periodLabel: letter.period_label || 'Letter',
    // Investors read this PDF too: the partners' "Missing information" section stays out.
    fullDraft: investorText(letter.full_draft),
    portfolioTableHtml: letter.portfolio_table_html,
    fundName: letterhead.name,
    fundLogo: letterhead.logo,
    fundAddress: contactBlock(letterhead),
    asOfFormatted: null,
    displayFont: displayFontOf(settingsRes.data?.theme),
  })

  const pdf = await renderHtmlToPdf(html)
  return { pdf, fileName: letterPdfFileName(fund?.name, letter.period_label) }
}
