// A member's digest as an email (HTML), as a Slack message (Block Kit) and as plain text. Pure: the
// content is loaded once (content.ts) and each channel only lays it out.

import type { MemberDigest, DigestApproval } from './content'
import { DIGEST_EVENTS, type DigestEventKey } from './events'

export interface RenderMeta {
  fundName: string
  /** The app's origin, no trailing slash; empty leaves links out. */
  siteUrl: string
}

const label = (k: DigestEventKey) => DIGEST_EVENTS.find(e => e.key === k)?.label ?? k

function esc(s: unknown): string {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

/** Slack mrkdwn: only &, < and > are special (https://api.slack.com/reference/surfaces/formatting#escaping). */
export function slackEscape(s: unknown): string {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

const num = (n: number) => Math.abs(n) >= 1000 ? n.toLocaleString('en-US', { maximumFractionDigits: 0 }) : n.toLocaleString('en-US', { maximumFractionDigits: 2 })
const pct = (p: number) => `${p > 0 ? '+' : p < 0 ? '−' : ''}${Math.abs(p).toFixed(0)}%`
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s)

const CLOSE_WORDS: Record<string, string> = { late: 'late', due: 'due', reopened: 'reopened', closed: 'closed' }
const RECON_WORDS: Record<string, string> = {
  missing: 'administrator figures not in yet', figures_in: 'figures in, not reviewed', open: 'findings open', ready: 'reviewed, waiting for sign-off',
}
const DEADLINE_WORDS: Record<string, string> = { overdue: 'overdue', due_soon: 'due soon', upcoming: 'coming up' }

/** One line per item, per section, in words both channels share. Links are app paths. */
interface Line { text: string; href?: string; linkText?: string; extra?: string }

function sections(d: MemberDigest): Array<{ key: DigestEventKey; lines: Line[]; footer?: { href: string; text: string } }> {
  const out: Array<{ key: DigestEventKey; lines: Line[]; footer?: { href: string; text: string } }> = []
  for (const key of d.events) {
    switch (key) {
      case 'approvals': {
        const a = d.approvals
        if (!a?.items.length) break
        out.push({
          key,
          lines: a.items.map(i => ({ text: i.summary, extra: i.stagedBy ? `staged by ${i.stagedBy}` : undefined })),
          footer: { href: '/pending-actions', text: a.more ? 'More waiting in Approvals' : 'Open Approvals' },
        })
        break
      }
      case 'company_updates':
        if (d.companyUpdates?.length) out.push({
          key,
          lines: d.companyUpdates.map(u => ({
            href: `/companies/${u.companyId}`, linkText: u.company,
            text: u.subject ? `: ${u.subject}` : '', extra: u.figures.length ? u.figures.join(' · ') : undefined,
          })),
        })
        break
      case 'kpi_moves':
        if (d.kpiMoves?.length) out.push({
          key,
          lines: d.kpiMoves.map(m => ({
            href: `/companies/${m.companyId}`, linkText: m.company,
            text: `, ${m.metric}: ${num(m.from)} → ${num(m.to)} (${pct(m.changePct)}, ${m.previousPeriod} to ${m.period})`,
          })),
        })
        break
      case 'unusual_values':
        if (d.unusualValues?.length) out.push({
          key,
          lines: d.unusualValues.map(r => ({ text: `${r.company}${r.metric ? `, ${r.metric}` : ''}${r.reason ? `: ${r.reason}` : ''}` })),
          footer: { href: '/review', text: 'Open Review' },
        })
        break
      case 'team_notes':
        if (d.teamNotes?.length) out.push({
          key,
          lines: d.teamNotes.map(n => ({ text: `${n.author}${n.company ? ` on ${n.company}` : ''}: ${clip(n.text, 240)}` })),
        })
        break
      case 'company_news':
        if (d.companyNews?.length) out.push({
          key,
          lines: d.companyNews.map(n => ({ text: `${n.company}: `, href: n.url, linkText: n.title })),
        })
        break
      case 'close_status': {
        const c = d.closeStatus
        if (!c?.items.length) break
        out.push({
          key,
          lines: c.items.map(i => ({ text: closeLine(i, c.label) })),
          footer: { href: '/funds/status', text: 'Open Status' },
        })
        break
      }
      case 'statement_review': {
        const r = d.statementReview
        if (!r?.items.length) break
        out.push({
          key,
          lines: r.items.map(i => ({
            href: i.link, linkText: i.entity,
            text: `: ${RECON_WORDS[i.state] ?? i.state}${i.openErrors || i.openWarnings ? ` (${i.openErrors} error${i.openErrors === 1 ? '' : 's'}, ${i.openWarnings} warning${i.openWarnings === 1 ? '' : 's'})` : ''} for ${r.label}`,
            extra: i.lpReportingDue ? `LP reporting due ${i.lpReportingDue}` : undefined,
          })),
        })
        break
      }
      case 'deadlines':
        if (d.deadlines?.length) out.push({
          key,
          lines: d.deadlines.map(i => ({
            href: i.link, linkText: i.title,
            text: `: ${DEADLINE_WORDS[i.state] ?? i.state}, ${i.dueDate}`, extra: i.detail ?? undefined,
          })),
        })
        break
    }
  }
  return out
}

function closeLine(i: NonNullable<MemberDigest['closeStatus']>['items'][number], quarter: string): string {
  const parts: string[] = []
  if (i.close !== 'closed') parts.push(`${quarter} close ${CLOSE_WORDS[i.close] ?? i.close}`)
  else parts.push(`${quarter} closed`)
  if (i.review === 'prepared') parts.push('review prepared, waiting for approval')
  if (i.openChecks) parts.push(`${i.openChecks} review check${i.openChecks === 1 ? '' : 's'} open`)
  if (i.lpReportingDue) parts.push(`LP reporting due ${i.lpReportingDue}`)
  return `${i.entity}: ${parts.join(', ')}`
}

const absolute = (href: string, siteUrl: string) => (/^https?:\/\//.test(href) ? href : siteUrl ? `${siteUrl}${href}` : null)

// ---------------------------------------------------------------------------------------------
// Email
// ---------------------------------------------------------------------------------------------

export function digestEmailSubject(fundName: string, d: MemberDigest): string {
  const parts = [
    d.approvals?.items.length ? `${d.approvals.items.length} to approve` : null,
    d.companyUpdates?.length ? `${d.companyUpdates.length} update${d.companyUpdates.length === 1 ? '' : 's'}` : null,
    d.deadlines?.length ? `${d.deadlines.length} deadline${d.deadlines.length === 1 ? '' : 's'}` : null,
    d.unusualValues?.length ? `${d.unusualValues.length} to review` : null,
    d.companyNews?.length ? `${d.companyNews.length} news` : null,
  ].filter(Boolean)
  return `${fundName}: your ${d.period === 'daily' ? 'day' : 'week'}${parts.length ? ` (${parts.join(', ')})` : ''}`
}

export function digestEmailHtml(d: MemberDigest, meta: RenderMeta): string {
  const link = (href: string | undefined, text: string) => {
    const url = href ? absolute(href, meta.siteUrl) : null
    return url ? `<a href="${esc(url)}" style="color:#2563eb;">${esc(text)}</a>` : esc(text)
  }
  const body = sections(d).map(s => {
    const items = s.lines.map(l =>
      `<li style="margin:0 0 4px;">${l.linkText ? link(l.href, l.linkText) : ''}${esc(l.text)}${l.extra ? `<br><span style="color:#555;">${esc(l.extra)}</span>` : ''}</li>`)
    const footer = s.footer ? `<p style="margin:6px 0 0;">${link(s.footer.href, s.footer.text)}</p>` : ''
    return `<h2 style="font-size:15px;margin:20px 0 6px;">${esc(label(s.key))}</h2><ul style="margin:0;padding-left:18px;">${items.join('')}</ul>${footer}`
  })
  const window = d.period === 'daily' ? 'the day since' : 'the week since'
  return `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;max-width:640px;font-size:14px;line-height:1.45;color:#111;">
  <p style="margin:0 0 4px;font-size:16px;"><strong>${esc(meta.fundName)}</strong>: ${window} ${esc(d.since)}</p>
  ${body.join('\n')}
  <p style="margin:24px 0 0;color:#888;font-size:12px;">You asked for this ${d.period} digest. ${link('/settings', 'Change or turn it off in Settings')}.</p>
</div>`
}

// ---------------------------------------------------------------------------------------------
// Slack
// ---------------------------------------------------------------------------------------------

export interface SlackRenderOptions {
  /** Show Approve / Reject buttons on approvals (the fund allows it and requests can be verified). */
  approvalButtons: boolean
}

/** The block_id of an approval's buttons: the interactions route finds the row to replace by it. */
export const approvalBlockId = (id: string) => `pa:${id}`

const SLACK_MAX_BLOCKS = 50
const SLACK_TEXT_LIMIT = 2900

function slackLink(href: string | undefined, text: string, siteUrl: string): string {
  const url = href ? absolute(href, siteUrl) : null
  // A URL with | or > would break out of the link syntax; such a link is shown as plain text.
  return url && !/[|<>]/.test(url) ? `<${url}|${slackEscape(text)}>` : slackEscape(text)
}

export function approvalBlocks(a: DigestApproval, meta: RenderMeta, opts: SlackRenderOptions): unknown[] {
  const text = `*${slackEscape(clip(a.summary, 500))}*${a.stagedBy ? `\nStaged by ${slackEscape(a.stagedBy)}` : ''}`
  const blocks: unknown[] = [{ type: 'section', text: { type: 'mrkdwn', text } }]
  const openUrl = absolute('/pending-actions', meta.siteUrl)
  const elements: unknown[] = []
  if (opts.approvalButtons && !a.confirmInApp) {
    elements.push(
      { type: 'button', text: { type: 'plain_text', text: 'Approve' }, style: 'primary', action_id: 'approve', value: a.id,
        confirm: { title: { type: 'plain_text', text: 'Approve this change?' }, text: { type: 'plain_text', text: clip(a.summary, 280) }, confirm: { type: 'plain_text', text: 'Approve' }, deny: { type: 'plain_text', text: 'Cancel' } } },
      { type: 'button', text: { type: 'plain_text', text: 'Reject' }, style: 'danger', action_id: 'reject', value: a.id },
    )
  }
  if (openUrl) elements.push({ type: 'button', text: { type: 'plain_text', text: a.confirmInApp ? 'Approve in the app' : 'Open' }, action_id: 'open', url: openUrl })
  if (elements.length) blocks.push({ type: 'actions', block_id: approvalBlockId(a.id), elements })
  return blocks
}

export function digestSlackMessage(d: MemberDigest, meta: RenderMeta, opts: SlackRenderOptions): { text: string; blocks: unknown[] } {
  const window = d.period === 'daily' ? 'Your day' : 'Your week'
  const blocks: unknown[] = [
    { type: 'header', text: { type: 'plain_text', text: clip(`${meta.fundName}: ${window.toLowerCase()} since ${d.since}`, 150) } },
  ]
  // Approvals first and with their own buttons; every other section is one block of lines.
  for (const s of sections(d)) {
    if (s.key === 'approvals' && d.approvals) {
      blocks.push({ type: 'section', text: { type: 'mrkdwn', text: `*${slackEscape(label('approvals'))}*` } })
      for (const a of d.approvals.items) blocks.push(...approvalBlocks(a, meta, opts))
      if (d.approvals.more) blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: slackLink('/pending-actions', 'More waiting in Approvals', meta.siteUrl) }] })
      blocks.push({ type: 'divider' })
      continue
    }
    const lines = s.lines.map(l => `• ${l.linkText ? slackLink(l.href, l.linkText, meta.siteUrl) : ''}${slackEscape(l.text)}${l.extra ? `\n    _${slackEscape(l.extra)}_` : ''}`)
    let text = `*${slackEscape(label(s.key))}*\n${lines.join('\n')}`
    if (s.footer) text += `\n${slackLink(s.footer.href, s.footer.text, meta.siteUrl)}`
    blocks.push({ type: 'section', text: { type: 'mrkdwn', text: text.length > SLACK_TEXT_LIMIT ? `${text.slice(0, SLACK_TEXT_LIMIT)}…` : text } })
  }
  blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: `You asked for this ${d.period} digest. ${slackLink('/settings', 'Change or turn it off in Settings', meta.siteUrl)}.` }] })
  // Slack refuses a message over 50 blocks: keep the header, cut the middle, keep the footer.
  const capped = blocks.length > SLACK_MAX_BLOCKS
    ? [...blocks.slice(0, SLACK_MAX_BLOCKS - 2), { type: 'context', elements: [{ type: 'mrkdwn', text: 'More in the app.' }] }, blocks[blocks.length - 1]]
    : blocks
  return { text: digestPlainText(d, meta).slice(0, 3000), blocks: capped }
}

// ---------------------------------------------------------------------------------------------
// Plain text (Slack's notification text, and anywhere markup is not wanted)
// ---------------------------------------------------------------------------------------------

export function digestPlainText(d: MemberDigest, meta: RenderMeta): string {
  const out = [`${meta.fundName}: ${d.period === 'daily' ? 'the day' : 'the week'} since ${d.since}`]
  for (const s of sections(d)) {
    out.push('', label(s.key))
    for (const l of s.lines) out.push(`- ${l.linkText ?? ''}${l.text}${l.extra ? ` (${l.extra})` : ''}`)
  }
  return out.join('\n')
}
