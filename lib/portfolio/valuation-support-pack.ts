// The valuation support pack: one PDF (a cover, the summary table and a page per holding, with a
// valued holding's memo) plus the holdings' source documents, valuation memos and workbooks, as a zip. Built from loadValuationSupport, so it shows exactly what
// the page shows to the same member. The HTML builder is pure; packValuationSupport renders it and
// fetches the files.

import JSZip from 'jszip'
import type { SupabaseClient } from '@supabase/supabase-js'
import { pdfFontCss, PDF_SANS, PDF_DISPLAY } from '@/lib/pdf-fonts'
import { performanceMoney } from '@/lib/accounting/fund-performance-format'
import { renderHtmlToPdf } from '@/lib/lp-report-pdf'
import { COMPANY_DOCUMENT_BUCKET } from '@/lib/companies/documents'
import { fundCurrency } from '@/lib/accounting/currency'
import { displayFontOf } from '@/lib/theme'
import { FLAG_LABEL, methodText, type SupportDocument, type SupportValuation, type ValuationSupport } from './valuation-support-rules'

/** Source files past this total are listed in the PDF but left out of the zip. */
export const PACK_FILE_BUDGET_BYTES = 150 * 1024 * 1024

const SOURCE_LABEL: Record<string, string> = {
  nav_statement: 'Manager NAV statement', nav: 'Manager NAV', price: 'Market price', round: 'Priced round', manual: 'Manual mark',
}

function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

/**
 * A valuation memo's markdown as plain HTML for the PDF: headings, paragraphs, bullet and numbered
 * lists, bold and italics, and pipe tables. Everything is escaped first; nothing else is rendered.
 */
export function memoHtml(md: string): string {
  const inline = (t: string) => esc(t)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*(?!\s)(.+?)\*(?!\*)/g, '$1<em>$2</em>')
  const out: string[] = []
  const lines = md.replace(/\r\n?/g, '\n').split('\n')
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) { i++; continue }
    const h = /^(#{1,6})\s+(.*)$/.exec(line)
    if (h) {
      const size = h[1].length <= 2 ? 13 : 11.5
      out.push(`<p style="font-size:${size}px;font-weight:600;margin:10px 0 4px;">${inline(h[2])}</p>`)
      i++
      continue
    }
    if (/^\s*\|/.test(line)) {
      const rows: string[][] = []
      while (i < lines.length && /^\s*\|/.test(lines[i])) {
        const cells = lines[i].trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim())
        if (!cells.every(c => /^:?-{2,}:?$/.test(c))) rows.push(cells)
        i++
      }
      const [head, ...body] = rows
      out.push(`<table style="margin:4px 0 8px;"><thead><tr>${(head ?? []).map(c => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${body.map(r => `<tr>${r.map(c => `<td style="${TD}">${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`)
      continue
    }
    const bullet = /^\s*[-*]\s+/
    const numbered = /^\s*\d+[.)]\s+/
    if (bullet.test(line) || numbered.test(line)) {
      const re = bullet.test(line) ? bullet : numbered
      const tag = re === bullet ? 'ul' : 'ol'
      const items: string[] = []
      while (i < lines.length && re.test(lines[i])) { items.push(lines[i].replace(re, '')); i++ }
      out.push(`<${tag} style="margin:2px 0 6px 16px;">${items.map(t => `<li>${inline(t)}</li>`).join('')}</${tag}>`)
      continue
    }
    const para: string[] = []
    while (i < lines.length && lines[i].trim() && !/^(#{1,6}\s|\s*\||\s*[-*]\s+|\s*\d+[.)]\s+)/.test(lines[i])) { para.push(lines[i].trim()); i++ }
    out.push(`<p style="margin:0 0 6px;">${inline(para.join(' '))}</p>`)
  }
  return out.join('\n')
}

const TD = 'padding:4px 6px;border-top:1px solid #e5e5e5;vertical-align:top;'
const NUM = `${TD}text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap;`

/** Folder-safe holding name, unique within the zip. */
export function folderName(name: string, used: Set<string>): string {
  const base = name.replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Holding'
  let out = base
  for (let i = 2; used.has(out.toLowerCase()); i++) out = `${base} (${i})`
  used.add(out.toLowerCase())
  return out
}

export function buildValuationSupportHtml(
  s: ValuationSupport,
  meta: { fundName: string; currency: string; generatedAt: string; displayFont?: string | null; omitted?: string[] },
): string {
  const m = (v: number | null | undefined) => performanceMoney(v, meta.currency, 0)
  const totalFv = s.rows.reduce((a, r) => a + r.fairValue, 0)
  const totalCost = s.rows.reduce((a, r) => a + r.cost, 0)

  const summaryRows = s.rows.map(r => `<tr>
    <td style="${TD}">${esc(r.company)}</td>
    <td style="${NUM}">${m(r.cost)}</td>
    <td style="${NUM}">${m(r.fairValue)}</td>
    <td style="${TD}white-space:nowrap;">${esc(r.lastMarkDate ?? '—')}</td>
    <td style="${TD}">${esc(r.lastMarkSource ? SOURCE_LABEL[r.lastMarkSource] : 'None')}</td>
    <td style="${TD}">${esc(methodText(r))}</td>
    <td style="${TD}white-space:nowrap;">${esc(r.holdingType === 'fund' ? (r.lastNavStatementDate ?? '—') : (r.latestFiguresDate ?? '—'))}</td>
    <td style="${TD}">${r.flags.length ? r.flags.map(f => esc(FLAG_LABEL[f])).join('<br>') : '—'}</td>
  </tr>`).join('')

  const docList = (docs: SupportDocument[]) => docs.length
    ? `<ul style="margin-left:14px;">${docs.map(d => `<li>${esc(d.filename)} <span style="color:#666;">(added ${esc(d.uploadedAt)})</span></li>`).join('')}</ul>`
    : '<p style="color:#666;">None on file.</p>'

  const holdingPages = s.rows.map(r => `<section style="page-break-before:always;">
    <h2 style="font-family:${PDF_DISPLAY};font-size:16px;font-weight:400;margin-bottom:4px;">${esc(r.company)}</h2>
    <p style="color:#555;margin-bottom:10px;">Cost ${m(r.cost)} · Fair value ${m(r.fairValue)} · Last mark ${esc(r.lastMarkDate ?? 'none')}${r.lastMarkSource ? ` (${esc(SOURCE_LABEL[r.lastMarkSource])})` : ''}</p>
    <p style="margin-bottom:10px;"><strong>Method this quarter:</strong> ${esc(methodText(r))}</p>
    ${r.valuations.filter(v => v.method === 'valued').map(v => valuationSection(v, m)).join('')}
    ${r.flags.length ? `<div style="border:1px solid #d4a017;border-radius:4px;padding:6px 8px;margin-bottom:10px;"><strong>Open questions</strong><ul style="margin-left:14px;">${r.flags.map(f => `<li>${esc(FLAG_LABEL[f])}</li>`).join('')}</ul></div>` : ''}
    <h3 style="font-size:12px;margin:8px 0 4px;">Mark changes in the period</h3>
    ${r.periodMarks.length ? `<table><thead><tr><th>Date</th><th>Kind</th><th style="text-align:right;">Change</th><th>Note</th></tr></thead><tbody>${r.periodMarks.map(pm => `<tr>
      <td style="${TD}">${esc(pm.date)}</td><td style="${TD}">${esc(SOURCE_LABEL[pm.source])}</td>
      <td style="${NUM}">${m(pm.change)}</td><td style="${TD}">${esc(pm.note ?? (pm.supported ? '' : 'No note or document'))}</td></tr>`).join('')}</tbody></table>`
      : '<p style="color:#666;">None.</p>'}
    ${r.holdingType === 'fund'
      ? `<h3 style="font-size:12px;margin:8px 0 4px;">Latest NAV statement</h3><p>${esc(r.lastNavStatementDate ?? 'None on file')}</p>`
      : `<h3 style="font-size:12px;margin:8px 0 4px;">Latest reported figures${r.latestFiguresSource ? ` <span style="font-weight:400;color:#555;">from “${esc(r.latestFiguresSource.subject ?? 'email')}”${r.latestFiguresSource.receivedAt ? `, received ${esc(String(r.latestFiguresSource.receivedAt).slice(0, 10))}` : ''}</span>` : ''}</h3>
      ${r.figures.length ? `<table><thead><tr><th>Metric</th><th>Period</th><th style="text-align:right;">Value</th><th>Source</th></tr></thead><tbody>${r.figures.map(f => `<tr>
        <td style="${TD}">${esc(f.metric)}</td><td style="${TD}">${esc(f.period)}</td>
        <td style="${NUM}">${esc(typeof f.value === 'number' ? f.value.toLocaleString('en-US') : f.value)}${f.unit ? ` ${esc(f.unit)}` : ''}</td>
        <td style="${TD}">${f.manual ? 'Entered by hand' : f.sourceEmailId ? 'Company email' : '—'}</td></tr>`).join('')}</tbody></table>`
        : '<p style="color:#666;">None reported.</p>'}`}
    <h3 style="font-size:12px;margin:8px 0 4px;">Round documents</h3>
    ${docList(r.roundDocuments)}
    <h3 style="font-size:12px;margin:8px 0 4px;">Documents added in the period</h3>
    ${docList(r.periodDocuments)}
  </section>`).join('')

  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><style>${pdfFontCss(meta.displayFont)}
  * { margin:0; padding:0; box-sizing:border-box; }
  body { font-family: ${PDF_SANS}; font-size:10.5px; color:#111; line-height:1.4; }
  table { width:100%; border-collapse:collapse; font-size:10px; }
  th { font-weight:600; text-align:left; padding:4px 6px; border-bottom:2px solid #ccc; color:#555; vertical-align:bottom; }
</style></head><body>
  <section>
    <h1 style="font-family:${PDF_DISPLAY};font-size:22px;font-weight:400;letter-spacing:-0.01em;">Valuation support</h1>
    <p style="font-size:13px;color:#333;">${esc(meta.fundName)}${s.vehicle !== 'all' ? ` · ${esc(s.vehicle)}` : ''}</p>
    <p style="font-size:11px;color:#555;margin-bottom:16px;">Period ${esc(s.periodStart)} to ${esc(s.periodEnd)} · ${s.counts.holdings} holdings · ${s.counts.flagged} with open questions</p>
    <table>
      <thead><tr>
        <th>Holding</th><th style="text-align:right;">Cost</th><th style="text-align:right;">Fair value</th>
        <th>Last mark</th><th>Basis</th><th>Method this quarter</th><th>Figures through</th><th>Open questions</th>
      </tr></thead>
      <tbody>${summaryRows}
        <tr><td style="${TD}font-weight:600;">Total</td><td style="${NUM}font-weight:600;">${m(totalCost)}</td><td style="${NUM}font-weight:600;">${m(totalFv)}</td><td colspan="5" style="${TD}"></td></tr>
      </tbody>
    </table>
    ${meta.omitted?.length ? `<p style="margin-top:12px;color:#555;">Left out of the zip for size, still on file in the app: ${meta.omitted.map(esc).join(', ')}.</p>` : ''}
    <p style="margin-top:16px;color:#777;font-size:9px;">Generated ${esc(meta.generatedAt.slice(0, 16).replace('T', ' '))} UTC. Figures are as recorded in the app at that time.</p>
  </section>
  ${holdingPages}
</body></html>`
}

function valuationSection(v: SupportValuation, m: (n: number | null | undefined) => string): string {
  const facts = [
    v.vehicle ? `Entity ${esc(v.vehicle)}` : null,
    v.statusLabel ? esc(v.statusLabel) : null,
    v.proposedValue != null ? `Proposed ${m(v.proposedValue)}` : null,
    v.rangeLow != null && v.rangeHigh != null ? `range ${m(v.rangeLow)} to ${m(v.rangeHigh)}` : null,
    v.weights ? `weights: ${esc(v.weights)}` : null,
    v.workbook ? `workbook ${esc(v.workbook.filename)}` : 'no workbook saved',
  ].filter(Boolean).join(' · ')
  return `<div style="border:1px solid #ccc;border-radius:4px;padding:8px 10px;margin-bottom:10px;">
    <p style="font-weight:600;margin-bottom:2px;">Valuation memo${v.skillVersion ? ` <span style="font-weight:400;color:#555;">(portfolio-company-valuation ${esc(v.skillVersion)})</span>` : ''}</p>
    <p style="color:#555;margin-bottom:6px;">${facts}</p>
    ${v.memo ? memoHtml(v.memo) : '<p style="color:#666;">Set to be valued; no memo saved yet.</p>'}
  </div>`
}

/** The memo's file name in a holding's folder. */
export function memoFileName(v: Pick<SupportValuation, 'vehicle'>, periodEnd: string): string {
  return `Valuation memo ${periodEnd}${v.vehicle ? ` ${v.vehicle}` : ''}.md`.replace(/[\\/:*?"<>|]+/g, '-')
}

export function packFileName(s: ValuationSupport): string {
  const label = s.vehicle === 'all' ? 'all-entities' : s.vehicle
  return `valuation-support-${label}-${s.periodEnd}`.replace(/[^a-zA-Z0-9\-]/g, '-') + '.zip'
}

/** The zip: the PDF at the top, then one folder per holding with its round and period documents. */
export async function packValuationSupport(
  admin: SupabaseClient,
  s: ValuationSupport,
  meta: { fundName: string; currency: string; displayFont?: string | null },
): Promise<{ body: Buffer; fileName: string }> {
  const zip = new JSZip()
  const used = new Set<string>()
  const omitted: string[] = []
  let budget = PACK_FILE_BUDGET_BYTES
  for (const r of s.rows) {
    const seen = new Set<string>()
    const valued = r.valuations.filter(v => v.method === 'valued')
    const workbooks = valued.map(v => v.workbook).filter((d): d is SupportDocument => !!d)
    const files = [...workbooks, ...r.roundDocuments, ...r.periodDocuments].filter(d => d.storagePath && !seen.has(d.id) && seen.add(d.id))
    const memos = valued.filter(v => v.memo)
    if (files.length === 0 && memos.length === 0) continue
    const folder = zip.folder(folderName(r.company, used))!
    const names = new Set<string>()
    for (const v of memos) {
      const name = memoFileName(v, s.periodEnd)
      names.add(name.toLowerCase())
      folder.file(name, v.memo!)
    }
    for (const d of files) {
      if (d.sizeBytes > budget) { omitted.push(`${r.company} / ${d.filename}`); continue }
      const { data, error } = await (admin as any).storage.from(COMPANY_DOCUMENT_BUCKET).download(d.storagePath)
      if (error || !data) { omitted.push(`${r.company} / ${d.filename}`); continue }
      const bytes = Buffer.from(await (data as Blob).arrayBuffer())
      budget -= bytes.length
      let name = d.filename.replace(/[\\/]+/g, '-')
      for (let i = 2; names.has(name.toLowerCase()); i++) name = d.filename.replace(/(\.[^.]*)?$/, ` (${i})$1`)
      names.add(name.toLowerCase())
      folder.file(name, bytes)
    }
  }
  const html = buildValuationSupportHtml(s, { ...meta, generatedAt: new Date().toISOString(), omitted })
  const pdf = await renderHtmlToPdf(html)
  const fileName = packFileName(s)
  zip.file(fileName.replace(/\.zip$/, '.pdf'), pdf)
  const body = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
  return { body, fileName }
}

/** The pack with the fund's own name, currency and display face. */
export async function buildValuationPackForFund(admin: SupabaseClient, fundId: string, support: ValuationSupport) {
  const db = admin as any
  const [{ data: fund }, { data: settings }, currency] = await Promise.all([
    db.from('funds').select('name').eq('id', fundId).maybeSingle(),
    db.from('fund_settings').select('theme').eq('fund_id', fundId).maybeSingle(),
    fundCurrency(admin, fundId),
  ])
  return packValuationSupport(admin, support, {
    fundName: (fund as { name?: string } | null)?.name ?? 'Fund',
    currency,
    displayFont: displayFontOf((settings as { theme?: unknown } | null)?.theme),
  })
}
