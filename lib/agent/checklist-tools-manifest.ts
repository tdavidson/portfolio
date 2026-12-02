// Pure metadata for the CHECKLIST tools (docs/spec/checklists.md). NO server imports (the Settings
// key UI lists these). Handlers live in checklist-tools.ts; the rules in lib/checklists, the same
// code the /api/checklists routes call.
//
// A checklist's area is its record's: accounting for a period close, LP capital for a call, a
// distribution or a quarter's statements, LP relations for a letter. So the tools are listed for
// anyone who can see checklists on some record type (`checklistInput`), and each call is checked
// against the record type it touches in lib/checklists.
//
//   checklist_templates      → the fund's templates, the automatic checks and the generic starters
//   checklist_template_save  → create a template or save a new version (write on its area)
//   checklists               → outstanding checklists, or one with its items
//   checklist_start          → start a template on a record and run its automatic checks
//   checklist_update_item    → done, not applicable, flagged or open, with a note and evidence
//   checklist_run_checks     → run a checklist's automatic checks again
//   checklist_review         → approve, decline or reopen (a person's decision; waits for approval from a chat)

import type { AgentToolMeta } from '@/lib/accounting/agent-tools-manifest'
import { CHECKS } from '@/lib/checklists/check-catalogue'
import { ITEM_STATUSES, RECORD_TYPES } from '@/lib/checklists/types'

const BASE = { domain: 'portfolio' as const, checklistInput: true as const }
const RECORD_TYPE = {
  type: 'string', enum: [...RECORD_TYPES],
  description: 'period_close (a vehicle\'s period), capital_call, distribution, lp_statements (a vehicle\'s quarter of LP statements) or lp_letter.',
}
const CHECKLIST_ID = { type: 'string', description: 'The checklist\'s id (checklists lists them).' }

export const CHECKLIST_TOOL_MANIFEST: AgentToolMeta[] = [
  {
    name: 'checklist_templates',
    description:
      "The fund's checklist templates: for each kind of record (period close, capital call, distribution, LP statements, LP letter), " +
      'its items with the control, the evidence expected, how to complete it, any automatic check and whether it is required before ' +
      'approval. Also lists the automatic checks an item can use and the generic starter templates. Pass template_id for one template.',
    scope: 'read',
    ...BASE,
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: {
        record_type: RECORD_TYPE,
        template_id: { type: 'string', description: 'One template, by id.' },
        include_archived: { type: 'boolean', description: 'Include archived templates.' },
      },
    },
  },
  {
    name: 'checklist_template_save',
    description:
      'Create a checklist template, or save a new version of one (pass its id). Each item has a label, the control (what has to be ' +
      'true), the evidence that proves it, how to complete it, an optional automatic_check from checklist_templates, and required ' +
      '(approval is refused while it is open). Items replace the whole list. from_starter: true begins from the generic starter for ' +
      'the record type. auto_attach starts it on every new call or distribution. archived: true retires it; checklists already ' +
      'started keep their version. Write the items the person asks for in their words; never invent a fund\'s controls.',
    scope: 'write',
    ...BASE,
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: {
        id: { type: 'string', description: 'The template to change. Omit to create one.' },
        record_type: RECORD_TYPE,
        name: { type: 'string', description: 'Up to 120 characters.' },
        description: { type: 'string' },
        from_starter: { type: 'boolean', description: 'Fill a new template from the generic starter for its record type.' },
        auto_attach: { type: 'boolean', description: 'Start this checklist on every new record of its type (capital calls and distributions).' },
        archived: { type: 'boolean' },
        items: {
          type: 'array',
          description: 'The items, in order. Replaces the list.',
          items: {
            type: 'object', required: ['label'],
            properties: {
              key: { type: 'string', description: 'Keep an existing item\'s key when re-saving it.' },
              label: { type: 'string' },
              control: { type: 'string', description: 'What has to be true.' },
              evidence: { type: 'string', description: 'What proves it.' },
              how_to: { type: 'string', description: 'How to complete it.' },
              auto_check: { type: 'string', enum: CHECKS.map(c => c.key), description: 'A built-in check that ticks it.' },
              required: { type: 'boolean', description: 'Approval is refused while it is open.' },
            },
          },
        },
      },
    },
  },
  {
    name: 'checklists',
    description:
      'Checklists on the fund\'s records, newest first: each with its record, template version, status (open, approved, declined) ' +
      'and counts of done, not applicable, flagged and open items. status: outstanding lists open and declined ones, for "what is ' +
      'left before the close?". Pass checklist_id for one checklist with every item: its control, evidence expected, how to complete ' +
      'it, status, note, evidence, automatic check result, and who completed it through which door.',
    scope: 'read',
    ...BASE,
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: {
        checklist_id: CHECKLIST_ID,
        record_type: RECORD_TYPE,
        status: { type: 'string', enum: ['outstanding', 'open', 'approved', 'declined'] },
        subject_id: { type: 'string', description: 'Checklists on one call, distribution or letter.' },
        vehicle: { type: 'string', description: 'Checklists on one vehicle, by name or id.' },
        period_end: { type: 'string', description: 'YYYY-MM-DD: checklists on that period.' },
        limit: { type: 'number', description: 'Up to 200 (default 50).' },
      },
    },
  },
  {
    name: 'checklist_start',
    description:
      'Start a template on a record: a capital call, distribution or LP letter by subject_id, or a vehicle\'s period by vehicle and ' +
      'period_end (a period close, or the quarter\'s LP statements). Copies the template\'s current items, runs their automatic checks ' +
      'and returns the checklist. Starting the same template on the same record again returns the one already there.',
    scope: 'write',
    runsDirectly: true,
    ...BASE,
    inputSchema: {
      type: 'object', required: ['template_id'], additionalProperties: false,
      properties: {
        template_id: { type: 'string', description: 'From checklist_templates.' },
        subject_id: { type: 'string', description: 'The call, distribution or letter.' },
        vehicle: { type: 'string', description: 'For a period close or LP statements.' },
        period_end: { type: 'string', description: 'YYYY-MM-DD, for a period close or LP statements.' },
      },
    },
  },
  {
    name: 'checklist_update_item',
    description:
      'Work one checklist item: done, not_applicable, flagged or open again, with a note and evidence. Marking an item done needs ' +
      'evidence of what you checked (a figure and where it came from, a link, a record id), unless the item has an automatic check ' +
      'that passes. not_applicable and flagged need a note saying why. Recorded against the person you work for, as done through ' +
      'their assistant. Check the item\'s control yourself from the fund\'s data before you mark it; when you cannot, leave it open ' +
      'or flag it, and say what is missing.',
    scope: 'write',
    runsDirectly: true,
    ...BASE,
    inputSchema: {
      type: 'object', required: ['checklist_id', 'item'], additionalProperties: false,
      properties: {
        checklist_id: CHECKLIST_ID,
        item: { type: 'string', description: 'The item\'s key or id.' },
        status: { type: 'string', enum: [...ITEM_STATUSES] },
        note: { type: 'string', description: 'Why, or what was checked. Up to 2,000 characters.' },
        evidence: {
          type: 'array',
          description: 'What proves it. Replaces the item\'s evidence.',
          items: {
            type: 'object', required: ['value'],
            properties: {
              kind: { type: 'string', enum: ['text', 'link', 'record', 'document'] },
              value: { type: 'string', description: 'The figure and its source, the link, the record id or the document name.' },
              label: { type: 'string' },
            },
          },
        },
      },
    },
  },
  {
    name: 'checklist_run_checks',
    description:
      'Run a checklist\'s automatic checks again, now: a pass ticks the item, a failure records why and re-opens an item only a ' +
      'check had ticked. Items a person ticked or marked not applicable stay as they are.',
    scope: 'write',
    runsDirectly: true,
    ...BASE,
    inputSchema: {
      type: 'object', required: ['checklist_id'], additionalProperties: false,
      properties: { checklist_id: CHECKLIST_ID },
    },
  },
  {
    name: 'checklist_review',
    description:
      'Approve a checklist, decline it with what needs doing, or reopen an approved one. A person\'s decision: call it only when ' +
      'the person says they reviewed it and want to approve or decline, never on your own review. Whoever worked items cannot ' +
      'approve while someone else in the fund could. Open items need acknowledge_open: true to approve anyway; a required item ' +
      'refuses approval. Decline and reopen need a comment.',
    scope: 'write',
    ...BASE,
    inputSchema: {
      type: 'object', required: ['checklist_id', 'decision'], additionalProperties: false,
      properties: {
        checklist_id: CHECKLIST_ID,
        decision: { type: 'string', enum: ['approve', 'decline', 'reopen'] },
        comment: { type: 'string', description: 'The reviewer\'s note. Required to decline or reopen.' },
        acknowledge_open: { type: 'boolean', description: 'Approve although items are still open or flagged.' },
      },
    },
  },
]
