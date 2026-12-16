// Pure metadata for the agent tools — name, description, scope, and JSON-Schema
// input contract. NO server imports, so this is safe to import into client
// components (e.g. the Settings key-management UI). The handlers live in
// agent-tools.ts, which merges these with server-side implementations.

import type { Domain } from '@/lib/access/domains'
import type { FeatureKey } from '@/lib/types/features'
import { RECEIVED_K1_FIELDS } from '@/lib/tax/received-k1-amounts'

export interface AgentToolMeta {
  name: string
  description: string
  scope: 'read' | 'write'
  /**
   * WHICH CONTENT AREA THIS TOOL READS OR WRITES — the authorization answer, checked against the
   * caller's grants before the tool runs and used to filter what `tools/list` even shows.
   *
   * Distinct from `domain` below, which is a DISPATCH concern (does this tool need a vehicle?) and
   * cannot answer it: several `ledger` tools are really LP capital (capital_accounts) or GP
   * economics (run_waterfall), and gating those as plain accounting would hand the partners' carry
   * to anyone who can reconcile the bank.
   *
   * Omitted = derived from `domain` (see ACCESS_DOMAIN_BY_DISPATCH in agent-tools.ts). Set it
   * explicitly wherever that derivation would be wrong.
   */
  accessDomain?: Domain
  /**
   * The fund-level switch this tool answers to, where its domain has no single one.
   *
   * `portfolio`, `relationships` and `lp_relations` each span several independently-switchable
   * features, so their DOMAIN has no `primaryFeature` — and `effectiveAccess` with no feature
   * treats the ceiling as wide open. Web routes avoid that by naming their own key
   * (route-domains.ts); a tool must too, or `hidden`/`off` simply doesn't apply to it over MCP —
   * not even for an admin.
   */
  accessFeature?: FeatureKey
  /**
   * `ledger` tools operate on ONE set of books, so the dispatcher resolves a vehicle for
   * them and injects a `vehicle` argument. EVERY OTHER DOMAIN IS FUND-SCOPED — a company
   * can sit in several vehicles, a deal belongs to no vehicle at all, and "how is the
   * fund doing" spans all of them — so they take an optional vehicle FILTER where it
   * makes sense and must never be forced to pick one.
   *
   * That is the only thing `domain` controls at dispatch (see `isLedgerTool`); the rest
   * is grouping for the settings UI. Adding a domain therefore costs a manifest, a
   * handler map, and one line in the registry — MCP, REST, scopes and rate limiting all
   * pick it up for free.
   *
   * Defaults to `ledger` when omitted, which is what every tool in this file is.
   */
  domain?: 'ledger' | 'portfolio' | 'diligence' | 'deals' | 'lp'
  /**
   * A write that is ALWAYS staged as this pending action (lib/pending-actions/registry.ts), from
   * any credential, a script's key included, and approved by a person. Its handler never runs.
   * For what goes out to LPs (publish_call_notices): an admin approves it in the app or from their
   * own chat, never a script's key.
   */
  stagesAs?: string
  /**
   * Deletes, merges or undoes posted books. Offered only when the deployment sets
   * AGENT_DESTRUCTIVE_ACTIONS=true, and then ALWAYS staged for an admin's approval, from any
   * credential (lib/agent/destructive.ts). Every such tool is also in ADMIN_ONLY_TOOLS.
   */
  destructive?: true
  /**
   * A write that changes no record, so it runs directly even from a chat that stages writes:
   * minting a signed upload URL (the file is only taken in by the register tool, which stages), or
   * a preview the assistant applies with tools that stage. Still gated at write, like its route.
   * Staging it would only lose its result: the URL or preview would reach the approver, not the chat.
   */
  runsDirectly?: true
  /**
   * A member with the `propose` level in this tool's domain may call it, and the call becomes a
   * proposal instead of the change: post_entry makes a draft marked as theirs
   * (lib/accounting/proposals.ts), runs directly rather than staging, and someone with write posts
   * or rejects it. Without this flag a proposer is refused like any reader.
   */
  proposable?: true
  /**
   * The tool's domain is the `area` its input names (lib/records/areas.ts), and every call needs
   * only read there, writes included: filing a record adds the fund's note about what the caller
   * can already see and changes nothing else. A call with no area (a list, a read by id) needs
   * read on some area, and the handler trims to the areas the caller reads. The credential must
   * still carry write to file, and the read-only demo files nothing. `accessDomain` is unused.
   */
  areaInput?: true
  /**
   * A checklist tool (lib/checklists): its area is the record type the call touches (accounting for
   * a period close, LP capital for calls, distributions and statements, LP relations for a letter),
   * which the handler checks. Listed for anyone who can see checklists on some record type, and a
   * write for anyone who can work them on one. `accessDomain` is unused.
   */
  checklistInput?: true
  inputSchema: Record<string, any>
}

const EMPTY_SCHEMA = { type: 'object', properties: {}, additionalProperties: false }

const JOURNAL_SOURCE_SCHEMA = { type: 'string', enum: ['quickbooks', 'carta'], description: 'Whose books these are (default quickbooks). Each source has its own account mapping.' }

/** One outside-ledger transaction (QuickBooks, Carta): a date and its balanced split lines (debit/credit as positive magnitudes). */
const QB_TRANSACTIONS_SCHEMA = {
  type: 'array',
  description: 'Journal transactions, each with balanced lines. Debits and credits are positive magnitudes, as QuickBooks prints them.',
  items: {
    type: 'object',
    required: ['date', 'lines'],
    properties: {
      date: { type: 'string', description: 'YYYY-MM-DD' },
      type: { type: 'string', description: 'Transaction type, e.g. "Journal Entry", "Bill" (QuickBooks) or "CAPITAL_CALL" (Carta event type)' },
      num: { type: 'string', description: 'The source document number or id — it is part of the idempotency key, so keep it stable across syncs' },
      memo: { type: 'string' },
      lines: {
        type: 'array',
        items: {
          type: 'object',
          required: ['account'],
          properties: {
            account: { type: 'string', description: 'Fully qualified source account name — the key the mapping is saved under' },
            name: { type: 'string', description: 'Payee, vendor or partner on the line (an LP name routes capital lines to that partner)' },
            memo: { type: 'string' },
            debit: { type: 'number' },
            credit: { type: 'number' },
          },
        },
      },
    },
  },
}
const ALLOCATION_ACTIONS = ['management_fee', 'expense', 'gain', 'distribution', 'carry', 'close_period']

export const AGENT_TOOL_MANIFEST: AgentToolMeta[] = [
  { name: 'list_accounts', description: "List the fund's chart of accounts (code, name, type).", scope: 'read', inputSchema: EMPTY_SCHEMA },
  // LP identities + commitments — the lp_capital tier, not plain bookkeeping.
  { name: 'list_entities', description: 'List LP entities with committed capital.', scope: 'read', accessDomain: 'lp_capital', inputSchema: EMPTY_SCHEMA },
  { name: 'capital_accounts', description: 'Per-LP capital-account roll-forward (beginning, contributions, distributions, fees, gains, ending) plus fund NAV.', scope: 'read', accessDomain: 'lp_capital', inputSchema: EMPTY_SCHEMA },
  { name: 'financial_statements', description: 'Trial balance, balance sheet, and income statement derived from posted entries. For a management company, also each member\'s capital roll-forward since inception (changesInMembersCapital). Pass asOf (YYYY-MM-DD) for the books as they stood on that date; the income statement then runs from inception to it. Default: today.', scope: 'read', inputSchema: { type: 'object', properties: { asOf: { type: 'string', description: 'ISO date (YYYY-MM-DD); strike the statements as of that date' } }, additionalProperties: false } },
  {
    name: 'list_journal',
    description: 'List journal entries with their postings, newest first, one page at a time. Returns { rows, total, hasMore, nextCursor }: when hasMore is true the list is INCOMPLETE — call again with cursor = nextCursor before drawing any conclusion from the whole journal.',
    scope: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Entries per page (default 100, max 500)' },
        cursor: { type: 'string', description: 'nextCursor from the previous page' },
        start: { type: 'string', description: 'ISO date; only entries on or after it' },
        end: { type: 'string', description: 'ISO date; only entries on or before it' },
        status: { type: 'string', enum: ['draft', 'posted', 'void'], description: 'Only entries in this state. Any filter here leaves voided entries out unless status is void, as the journal page does.' },
        search: { type: 'string', description: 'Text to find in memos, references, account names and amounts' },
        adjusting: { type: 'boolean', description: 'true: only adjusting entries (the AJE list); false: only the rest' },
        book: { type: 'string', enum: ['actual', 'tax'], description: 'tax lists the book-to-tax adjusting entries. Default actual.' },
        entry_id: { type: 'string', description: 'One entry by id, with its postings' },
      },
    },
  },
  {
    name: 'post_entry',
    description: 'Post a balanced double-entry journal entry. Postings use account codes; amounts are signed (debits positive, credits negative) and MUST sum to zero. ' +
      'From someone who can only propose journal entries (an auditor, a tax preparer), the entry is saved as a DRAFT marked as their proposal, whatever status is asked for, ' +
      'and the result says proposed: true; tell them it waits for someone with write access to post or reject it.',
    scope: 'write',
    proposable: true,
    inputSchema: {
      type: 'object',
      required: ['entryDate', 'postings'],
      properties: {
        entryDate: { type: 'string', description: 'ISO date YYYY-MM-DD' },
        memo: { type: 'string' },
        sourceType: { type: 'string' },
        status: { type: 'string', enum: ['draft', 'posted'], description: 'default posted' },
        reference: { type: 'string', description: 'A check, wire or invoice number (up to 80 characters)' },
        adjusting: { type: 'boolean', description: 'Flag it as an adjusting entry (AJE)' },
        vendor: { type: 'string', description: 'The payee: a vendor name or id from vendors' },
        postings: {
          type: 'array',
          items: {
            type: 'object',
            required: ['accountCode', 'amount'],
            properties: {
              accountCode: { type: 'string' },
              amount: { type: 'number', description: 'signed: debit positive, credit negative' },
              currency: { type: 'string', description: 'default USD' },
              lpEntityId: { type: 'string' },
            },
          },
        },
      },
    },
  },
  {
    name: 'proposed_entries',
    description:
      'Journal entries proposed by someone who can only propose (an auditor, a tax preparer, a fund administrator without posting rights), newest first. ' +
      'Open proposals are drafts waiting for someone with write access: post one with post_drafts (ids), change it in the journal first if needed, or reject it with discard_drafts (ids). ' +
      'includeClosed also lists proposals already posted or rejected.',
    scope: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        includeClosed: { type: 'boolean', description: 'default false: only proposals still waiting' },
        limit: { type: 'number', description: 'default 50, max 200' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'withdraw_proposal',
    description:
      'Withdraw one of your own proposed journal entries while it is still a draft (the journal\'s Withdraw). For someone who can only propose; ' +
      'someone with write rejects a proposal with discard_drafts instead.',
    scope: 'write',
    proposable: true,
    inputSchema: {
      type: 'object',
      properties: { entry_id: { type: 'string', description: 'The proposal\'s entry id, from proposed_entries.' } },
      required: ['entry_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'add_account',
    description: "Add one account to the vehicle's chart of accounts (code, name, type). Refuses a code the vehicle already has.",
    scope: 'write',
    inputSchema: {
      type: 'object',
      required: ['code', 'name', 'type'],
      properties: {
        code: { type: 'string', description: '1-20 characters: letters, digits, dot, dash or underscore' },
        name: { type: 'string' },
        type: { type: 'string', enum: ['asset', 'liability', 'equity', 'income', 'expense'] },
        subtype: { type: 'string', description: 'optional subtype, e.g. interest_income' },
      },
    },
  },
  {
    name: 'add_partner',
    description: "Add a partner (LP, GP or GP-entity member) to the vehicle with a commitment, and open their capital account. Reuses an existing investor/entity with the exact same name, and sets that entity's partner class.",
    scope: 'write',
    // Creates partners and commitments — LP capital, not just accounting.
    accessDomain: 'lp_capital',
    inputSchema: {
      type: 'object',
      required: ['name'],
      properties: {
        name: { type: 'string', description: 'entity name; an exact match reuses the existing entity' },
        partnerClass: { type: 'string', enum: ['lp', 'gp'], description: 'default lp' },
        commitment: { type: 'number', description: 'commitment to this vehicle (default 0)' },
      },
    },
  },
  {
    name: 'allocation',
    description: 'Compute and post a period allocation or period close: management_fee, expense, gain, distribution, carry, or close_period. ' +
      'Idempotent: an identical entry (same action, date and lines) already in the books is refused, naming it; a preview says so as alreadyBooked.',
    scope: 'write',
    inputSchema: {
      type: 'object',
      required: ['action', 'entryDate'],
      properties: {
        action: { type: 'string', enum: ALLOCATION_ACTIONS },
        entryDate: { type: 'string' },
        memo: { type: 'string' },
        annualRate: { type: 'number', description: 'management_fee: decimal, e.g. 0.02' },
        periodFraction: { type: 'number', description: 'management_fee: e.g. 0.25 for a quarter' },
        fromSchedule: { type: 'boolean', description: "management_fee: charge what the vehicle's dated fee schedule sets for the period entryDate falls in (rate, basis, step-downs, organizational expense cap), instead of annualRate × periodFraction on commitments." },
        amount: { type: 'number', description: 'expense / gain total' },
        overrides: { type: 'object', description: 'management_fee: per-LP { rateOverride, exempt }' },
        perLp: { type: 'object', description: 'distribution / carry: { lpEntityId: amount }. distribution pays cash: a partner\'s amount settles their declared, unpaid distribution (Dr 2300 payable) first, and only the excess reduces capital.' },
        post: { type: 'boolean', description: 'default true; false returns a preview' },
      },
    },
  },
  {
    name: 'fee_schedule',
    description: "The vehicle's management fee schedule as the Allocation terms page stores it (frequency, dates, rate steps and bases, organizational expense cap, offsets), and every period it covers: dates, the rate and basis in force, gross, offsets and net fee (side letters applied), what is booked against it (fee expense net of offsets dated in the period, with the entries), and a status of booked, partial, over, unbooked or upcoming. Read it to see what is due and what is missing. The stored, editable periods (with catch-ups, equalization fees, posting and invoices) are fee_periods and update_fee_periods.",
    scope: 'read',
    inputSchema: EMPTY_SCHEMA,
  },
  {
    name: 'set_fee_schedule',
    description: "Set (or clear, with schedule null) the vehicle's management fee schedule as the LPA states it, the same as the Allocation terms page: frequency (quarterly, semiannual, annual), start, end (exclusive), steps [{ from, rate (annual fraction, 0.02 = 2%), basis (commitments, invested, nav) }], optional organizationalExpenseCap and offsets by kind of portfolio-company fee (share 0 to 1). Replaces the whole schedule. Side-letter rates and exemptions live on the allocation terms (set_allocation_terms).",
    scope: 'write',
    inputSchema: {
      type: 'object',
      required: ['schedule'],
      properties: {
        schedule: {
          type: ['object', 'null'],
          properties: {
            frequency: { type: 'string', enum: ['quarterly', 'semiannual', 'annual'] },
            start: { type: 'string', description: 'YYYY-MM-DD, the first period\'s first day.' },
            end: { type: 'string', description: 'YYYY-MM-DD, exclusive: the day the fee stops.' },
            steps: {
              type: 'array',
              items: {
                type: 'object',
                required: ['from', 'rate', 'basis'],
                properties: {
                  from: { type: 'string', description: 'YYYY-MM-DD.' },
                  rate: { type: 'number', description: 'Annual rate as a fraction (0.02 = 2%).' },
                  basis: { type: 'string', enum: ['commitments', 'invested', 'nav'] },
                },
              },
            },
            organizationalExpenseCap: { type: 'number' },
            offsets: { type: 'object', description: '{ kind: share } for portfolio-company fees, share 0 to 1.' },
            timing: { type: 'string', enum: ['advance', 'arrears'], description: 'When each period\'s fee falls due: its first day (advance, the default) or its last.' },
            postMode: { type: 'string', enum: ['off', 'draft', 'post'], description: 'What the daily run does on each due date: nothing (off, the default), draft entries and a draft invoice, or posted entries and an issued invoice.' },
            monthlyAccrual: { type: 'boolean', description: 'Spread each period monthly, whenever the cash arrives. In advance: the period is billed whole on its due date (fund prepaid fees and payable; manager receivable and deferred revenue), and the 1st of each month recognizes its share (fund expense out of prepaid; manager income out of deferred revenue). In arrears: the fee accrues month by month. Turning it on creates the vehicle\'s management fee spread, a recurring journal entry (recurring_entries) that books the months in its own mode; off pauses it. Off by default; rarely needed on cash-basis books.' },
            bookManagerSide: { type: 'boolean', description: 'Also book the linked management company\'s receivable and income (default true when a management company is linked to the fund).' },
            reminderDays: { type: 'number', description: 'Days before a due date that the reminder digest lists an unbooked fee (default 5).' },
          },
        },
      },
    },
  },
  {
    name: 'fee_periods',
    description: "The vehicle's management fee schedule written out period by period, as the admin edits and books it: each period's dates, due date, rate, basis, the capital the fee is calculated on, gross, offsets, its per-partner lines (fee, catch_up for a later closer, equalization, adjustment), status (scheduled, drafted, posted, waived), whether an admin edited it (edited periods are kept when regenerating), the entries booked for it, and its invoice (number, date, status, amount). Also the linked management company and `stale`: how many periods would change if regenerated from the terms. Run update_fee_periods action generate first if there are none.",
    scope: 'read',
    inputSchema: EMPTY_SCHEMA,
  },
  {
    name: 'update_fee_periods',
    description: "Change the vehicle's management fee periods, as the fee schedule in the app does. action generate: write the periods from the fee schedule terms (adds missing ones, rewrites unedited unbooked ones, keeps edited and booked ones). edit (periodId, patch): change dueDate, rate, basis (commitments, invested, nav, other), basisAmount (capital the fee is calculated on; with rate it re-prices the fee as capital × rate × months / 12), fee (rescales the partners' fee lines), note, or lines (replaces all: [{ lpEntityId, kind fee|catch_up|equalization|adjustment, amount, note? }]); the period is then locked against regeneration. reset (periodId): hand it back to the terms. waive / unwaive (periodId). post (periodId, all?): book it (the fund's fee and payable, each partner's capital charged its own lines, and the management company's receivable and income when one is linked) and issue its invoice; a drafted period's drafts are posted. draft (periodId, all?): the same as drafts and a draft invoice. Without all, only what is due by today is booked (monthly accruals through today).",
    scope: 'write',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['generate', 'edit', 'reset', 'waive', 'unwaive', 'post', 'draft'] },
        periodId: { type: 'string' },
        all: { type: 'boolean', description: 'post/draft: book every slice now, not only those due by today.' },
        patch: {
          type: 'object',
          properties: {
            dueDate: { type: 'string', description: 'YYYY-MM-DD.' },
            rate: { type: 'number', description: 'Annual rate as a fraction (0.02 = 2%).' },
            basis: { type: 'string', enum: ['commitments', 'invested', 'nav', 'other'] },
            basisAmount: { type: 'number' },
            fee: { type: 'number' },
            note: { type: ['string', 'null'] },
            lines: {
              type: 'array',
              items: {
                type: 'object',
                required: ['lpEntityId', 'amount'],
                properties: {
                  lpEntityId: { type: 'string' },
                  kind: { type: 'string', enum: ['fee', 'catch_up', 'equalization', 'adjustment'] },
                  amount: { type: 'number' },
                  note: { type: 'string' },
                },
              },
            },
          },
        },
      },
    },
  },
  {
    name: 'recurring_entries',
    description: "The vehicle's recurring journal entries, as the Recurring tab of the journal shows them: each entry's name, memo, kind (fixed lines, or management_fee_spread: the monthly fee spread computed from the fee schedule), cadence (frequency monthly, quarterly, semiannual or annual on dayOfMonth, 31 = last day, from startDate's month, until endDate), mode (remind: the reminder digest lists it and the close suggests it; draft: the daily run saves drafts; post: the daily run posts it), its lines (debits positive) with account codes, the amount one occurrence moves, nextDue, lastBooked, missed (due dates on or before today with nothing booked; the daily run never books dates before the mode was set, so these wait for a person), drafts waiting to be posted, active, and lastError. Also the templates a new entry can start from (accounts prefilled by type; the fee spread only where a fee schedule exists).",
    scope: 'read',
    inputSchema: EMPTY_SCHEMA,
  },
  {
    name: 'preview_recurring_entry',
    description: "The review step before booking a recurring journal entry's due dates: for each date, what booking it would do (draft, post, post_draft for a draft waiting, or skip with the reason: already booked, not a due date), the memo, and the lines with account codes and amounts. Writes nothing. Show it to the person, then book with update_recurring_entries action book.",
    scope: 'read',
    inputSchema: {
      type: 'object',
      required: ['id', 'dates', 'mode'],
      properties: {
        id: { type: 'string' },
        dates: { type: 'array', items: { type: 'string' }, description: 'Due dates, YYYY-MM-DD (recurring_entries lists missed ones).' },
        mode: { type: 'string', enum: ['draft', 'post'] },
      },
    },
  },
  {
    name: 'update_recurring_entries',
    description: "Change the vehicle's recurring journal entries, as the Recurring tab of the journal does. action create (entry: { name, memo?, sourceType?, frequency, dayOfMonth, startDate, endDate?, mode?, reminderDays?, requiredForClose?, lines: [{ accountId, amount (debit +, credit -), lpEntityId? }] }, template? to note which template it came from), or create with template 'management_fee_spread' (and mode?) to spread the vehicle's management fee monthly: the 1st of each month recognizes that month's share of a fee billed in advance out of prepaid fees (and deferred revenue on the management company); the bill and invoice stay on the fee schedule. update (id, entry: any of those fields; a fee spread takes only name, memo, dates, mode and reminder settings). pause / resume / delete (id; booked entries stay in the journal). book (id, dates, mode draft|post): book those due dates, as drafts or posted (mode post also posts drafts waiting). Before book, run preview_recurring_entry and show the person exactly what will be written. Use recurring_entries for ids, missed dates and account ids (list_accounts for others). In memos, {month}, {quarter}, {year} and {date} are filled in per date.",
    scope: 'write',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['create', 'update', 'pause', 'resume', 'delete', 'book'] },
        id: { type: 'string' },
        template: { type: 'string', description: "create: 'management_fee_spread' for the fee spread, or the template key a fixed entry started from." },
        mode: { type: 'string', enum: ['remind', 'draft', 'post'], description: 'create with the fee spread template: its mode. book: draft or post.' },
        dates: { type: 'array', items: { type: 'string' }, description: 'book: due dates, YYYY-MM-DD.' },
        entry: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            memo: { type: ['string', 'null'] },
            sourceType: { type: 'string', description: 'What the entry is, for the capital roll-forward: manual, management_fee, partnership_expense, organizational_expense, income, valuation, …' },
            frequency: { type: 'string', enum: ['monthly', 'quarterly', 'semiannual', 'annual'] },
            dayOfMonth: { type: 'number', description: '1 to 31; 31 is the last day of the month.' },
            startDate: { type: 'string', description: 'YYYY-MM-DD. The cadence counts from this month.' },
            endDate: { type: ['string', 'null'] },
            mode: { type: 'string', enum: ['remind', 'draft', 'post'] },
            reminderDays: { type: 'number', description: 'Days before a due date the reminder digest lists it (default 3).' },
            requiredForClose: { type: 'boolean' },
            lines: {
              type: 'array',
              items: {
                type: 'object',
                required: ['accountId', 'amount'],
                properties: { accountId: { type: 'string' }, amount: { type: 'number' }, lpEntityId: { type: 'string' } },
              },
            },
          },
        },
      },
    },
  },
  {
    name: 'list_periods',
    description: 'List the vehicle\'s fiscal periods and whether each is open or closed (locked).',
    scope: 'read',
    inputSchema: EMPTY_SCHEMA,
  },
  {
    name: 'period_entries',
    description:
      'The allocation entries a CLOSED period posted, read back from the ledger (the Periods page\'s entries for a period): ' +
      'the close\'s own entries and the allocations made as entries were posted in the period, each with its lines by account ' +
      'and partner. Name the period by period_id (list_periods) or by periodEnd, its last day.',
    scope: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        period_id: { type: 'string', description: "The period's id, from list_periods." },
        periodEnd: { type: 'string', description: 'YYYY-MM-DD: the last day of a closed period, instead of period_id.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'preview_close',
    description: 'Preview closing a vehicle THROUGH a date without changing anything: the months the close would cover (it starts the day after the last closed period, so there are no gaps), what each month would allocate to each partner, and anything blocking it, such as drafts still sitting inside the window. Run this before close_period.',
    scope: 'read',
    inputSchema: {
      type: 'object',
      required: ['periodEnd'],
      properties: {
        periodEnd: { type: 'string', description: 'ISO date to close through (YYYY-MM-DD), usually a month-end' },
      },
    },
  },
  {
    name: 'create_suggested_drafts',
    description:
      "Create the suggested draft entries the Close page offers for a vehicle's open months: occurrences of its recurring " +
      'journal entries that are due and not yet booked, and entries that repeated in each of the last two months. Run it ' +
      'first with dryRun: true (or no ids) to list the suggestions for the months from the first open one through ' +
      'periodEnd, each with its id, date, memo, lines and why it is suggested; then call again with the ids to create ' +
      'them as drafts. Only drafts are made: review and post them with post_drafts. If the suggestions changed since ' +
      'the dry run, nothing is created and you are asked to run it again.',
    scope: 'write',
    inputSchema: {
      type: 'object',
      required: ['periodEnd'],
      properties: {
        periodEnd: { type: 'string', description: 'YYYY-MM-DD: the last date of the window, as for preview_close. The window starts at the first open month.' },
        ids: { type: 'array', items: { type: 'string' }, description: 'The suggestions to create, by the ids a dry run returned.' },
        dryRun: { type: 'boolean', description: 'List the suggestions and create nothing. The default when no ids are given.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'close_period',
    description: 'Close the books THROUGH a date: every open month from the day after the last closed period up to periodEnd is closed in order, allocating its P&L to the partners and locking it against new postings. Stops at the first month that fails and leaves the earlier ones closed; calling again picks up from there. Run preview_close (or close_status) first. periodStart is ignored: a close cannot leave gaps.',
    scope: 'write',
    inputSchema: {
      type: 'object',
      required: ['periodEnd'],
      properties: {
        periodEnd: { type: 'string', description: 'YYYY-MM-DD to close through.' },
        periodStart: { type: 'string', description: 'Ignored: closing runs through periodEnd from the first open period. Accepted for older callers.' },
        label: { type: 'string', description: 'Ignored. Accepted for older callers.' },
      },
    },
  },
  {
    name: 'reallocate_vehicle',
    description:
      'Re-split a vehicle\'s posted entries across its partners again, from a date, under the partner terms and commitment ' +
      'history as they stand now: after a partner is made fee-exempt, or a secondary transfer is recorded with its real date, ' +
      'neither of which changes an allocation already made. Every entry in the window that carries a partner allocation is ' +
      're-split in date order, the same way posting splits it, and its old allocation is replaced. Fund totals do not move; ' +
      'partners\' capital accounts do. The window must be open: reopen_period from the same date first, and close again ' +
      'afterwards. Stops for time with `remaining` and a `cursor`: call again with the cursor until remaining is 0, because ' +
      'until then the entries after the cursor carry no allocation. Admin only.',
    scope: 'write',
    inputSchema: {
      type: 'object',
      required: ['from'],
      properties: {
        from: { type: 'string', description: 'YYYY-MM-DD: the first entry date to re-split.' },
        through: { type: 'string', description: 'YYYY-MM-DD: the last entry date to re-split. Default: every later entry.' },
        cursor: { type: 'string', description: 'The cursor a run that stopped for time returned; resumes it. Leave out to start.' },
      },
    },
  },
  {
    name: 'reopen_period',
    description:
      'Reopen closed fiscal period(s) so entries can be posted or changed in them: the period named (or every closed period covering ' +
      'or after from_date) and every closed period after it, newest first, voiding each one\'s close allocation entries. Close again ' +
      'afterwards to re-allocate. A reason is required and goes on the audit trail. Refused inside a closed tax year. The voided ' +
      'allocation entries stay void (closing again books new ones), and K-1s already issued for those years are named in the result ' +
      'but not withdrawn. Find periods with list_periods. Admin only: from chat it is staged for an admin to approve; show the ' +
      'person the staged preview, which lists the periods it would reopen.',
    scope: 'write',
    inputSchema: {
      type: 'object',
      required: ['reason'],
      properties: {
        period_id: { type: 'string', description: 'A closed period id from list_periods. Or pass from_date.' },
        from_date: { type: 'string', description: 'YYYY-MM-DD: reopen every closed period covering or after this date.' },
        reason: { type: 'string', description: 'Why, in a sentence. Recorded in the audit trail.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'export_ledger_text',
    description: "Export the vehicle's ledger (every non-void entry, oldest first) as plain-text double-entry. Returns { text, entries, total, truncated }: a large ledger comes in pages — when truncated is true, call again with the returned cursor (and the same start/end) until it is false; the text alone is NOT the whole ledger.",
    scope: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        start: { type: 'string', description: 'ISO date; only entries on or after it' },
        end: { type: 'string', description: 'ISO date; only entries on or before it' },
        asOf: { type: 'string', description: 'ISO date; same as end (a snapshot as of that date)' },
        cursor: { type: 'string', description: 'cursor from the previous page' },
      },
    },
  },
  {
    name: 'post_ledger_text',
    description: 'Author entries as plain-text double-entry: parse and persist each balanced entry. Accounts are referenced by name (Root:Slug:Code) or by chart code.',
    scope: 'write',
    inputSchema: {
      type: 'object',
      required: ['text'],
      properties: {
        text: { type: 'string', description: 'plain-text double-entry transactions' },
        reviewToken: { type: 'string', description: 'Token returned by the import comparison. Supply only after presenting the differences and the user authorizes proceeding.' },
        status: { type: 'string', enum: ['draft', 'posted'], description: 'override the per-entry flag' },
      },
    },
  },
  {
    name: 'reconcile',
    description: "Quick check of the ledger's capital accounts against admin figures, as of today. `admin` is { lpEntityId: { ending, ... } }. " +
      'Nothing is saved. To keep the tie-out for a quarter, with likely causes for each break and a place in reconciliation_status, ' +
      "run statement_review_run with input 'package' and the partners' figures instead.",
    scope: 'read',
    // Returns per-LP capital figures, so it sits with the capital accounts it reconciles.
    accessDomain: 'lp_capital',
    inputSchema: {
      type: 'object',
      properties: {
        admin: { type: 'object', description: 'per-LP admin capital figures' },
        tolerance: { type: 'number', description: 'default 0.01' },
      },
    },
  },
  {
    name: 'import_bank_transactions',
    description: 'Import a CSV/TSV transaction feed (bank, Ramp, QuickBooks export): parse, dedup, stage, and draft a balanced entry per row for review.',
    scope: 'write',
    inputSchema: {
      type: 'object',
      required: ['csv'],
      properties: {
        csv: { type: 'string', description: 'CSV/TSV with date, description, and amount (or debit/credit) columns' },
        reviewToken: { type: 'string', description: 'Token returned by the import comparison. Supply only after presenting the differences and the user authorizes proceeding.' },
        source: { type: 'string', description: 'csv | plaid | ramp | quickbooks (default csv)' },
      },
    },
  },
  // Importing an outside general ledger (QuickBooks, Carta fund admin) — what a connector calls
  // after reading the source's API or MCP server, instead of a person pasting a Journal export.
  // Same three steps and same code path as the Accounting → QuickBooks page
  // (lib/accounting/quickbooks/import-journal.ts): accounts → mapping → import as drafts. Each
  // source keeps its own mapping and tags its entries with its own source_type (sources.ts).
  {
    name: 'journal_import_accounts',
    description: "Step 1 of importing an outside general ledger (QuickBooks or Carta): list the source's accounts a batch of journal transactions touches, with the saved mapping for each and a proposed chart code where none is saved. Writes nothing. Pass `transactions` (structured) or `text` (a QuickBooks Journal report export).",
    scope: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        transactions: QB_TRANSACTIONS_SCHEMA,
        text: { type: 'string', description: 'A QuickBooks Journal report export (CSV/TSV), instead of transactions' },
        source: JOURNAL_SOURCE_SCHEMA,
      },
    },
  },
  {
    name: 'save_journal_mapping',
    description: "Step 2: save confirmed source account → chart code mappings for this vehicle and source. A saved mapping always wins over a later proposal. Confirm proposals with the user before saving them; a wrong mapping misstates the account for every period imported.",
    scope: 'write',
    inputSchema: {
      type: 'object',
      required: ['rows'],
      properties: {
        source: JOURNAL_SOURCE_SCHEMA,
        rows: {
          type: 'array',
          items: {
            type: 'object',
            required: ['qbAccount'],
            properties: {
              qbAccount: { type: 'string', description: 'The source account name, exactly as in the transactions (e.g. "Investments:Acme Ventures III")' },
              accountCode: { type: 'string', description: 'Chart code on this vehicle' },
              excluded: { type: 'boolean', description: 'Deliberately not imported; transactions touching it are skipped whole' },
              taxBook: { type: 'boolean', description: "The source account is kept on a tax basis only (a preparer's year-end K-1 entries, tax-basis write-offs). Every transaction touching it imports, whole, into the TAX book instead of the actual ledger, so it does not move book capital. Omit to keep the saved flag; ignored when excluded." },
              note: { type: 'string' },
            },
          },
        },
      },
    },
  },
  {
    name: 'import_journal',
    description: 'Step 3: import outside journal transactions (QuickBooks or Carta) as DRAFT journal entries for review (nothing posts). Idempotent: a transaction already imported is matched, not duplicated, so overlapping date windows are safe to resend; the `duplicates` in the result says which entry each matched transaction matched and why, and `recovered` lists transactions an earlier import wrongly skipped as duplicates (same date and amount, different payee). Transactions touching an unmapped account are skipped and named. A transaction touching an account mapped `taxBook` imports whole into the tax book (`taxBook` in the result says how many and why; one in a closed tax year is refused and named); one already imported into the other book is listed in `bookConflicts` and left where it is. Pass `transactions` (structured) or `text` (a QuickBooks Journal report export).',
    scope: 'write',
    inputSchema: {
      type: 'object',
      properties: {
        transactions: QB_TRANSACTIONS_SCHEMA,
        text: { type: 'string', description: 'A QuickBooks Journal report export (CSV/TSV), instead of transactions' },
        dryRun: { type: 'boolean', description: 'Report what would be created without writing (default false)' },
        reviewToken: { type: 'string', description: 'Token returned by the import comparison. Supply only after presenting the differences and the user authorizes proceeding.' },
        sourceLabel: { type: 'string', description: 'Shown in the import history, e.g. "quickbooks-connector 2026-10-01..2026-10-31"' },
        source: JOURNAL_SOURCE_SCHEMA,
      },
    },
  },
  {
    name: 'categorize_bank_transactions',
    description: 'AI-categorize staged (drafted) bank transactions against the chart of accounts and re-point their draft entries.',
    scope: 'write',
    inputSchema: {
      type: 'object',
      properties: { ids: { type: 'array', items: { type: 'string' }, description: 'specific transaction ids; omit for all drafted' } },
    },
  },
  {
    name: 'book_capital_call',
    description: "Book a bank inflow as one partner's capital-call payment, replacing its two-line draft (the bank page's Match to capital call). Name the partner (lpEntityId from list_lps): with a called-but-unfunded balance it funds that call (Dr cash / Cr the receivable); with none it recognizes and funds one in a single step. A wire is one partner's money, so an inflow is never split across partners. For declared calls, try auto_match_bank_capital first; to settle against a capital-call entry already on the books, use link_bank_transaction.",
    scope: 'write',
    // Books to one partner's capital — LP capital, not just a bank entry.
    accessDomain: 'lp_capital',
    inputSchema: {
      type: 'object',
      required: ['bankTransactionId', 'lpEntityId'],
      properties: {
        bankTransactionId: { type: 'string' },
        lpEntityId: { type: 'string', description: 'The partner who sent the wire (an LP entity id from list_lps).' },
      },
    },
  },
  {
    name: 'book_distribution_from_bank',
    description: "Book a bank outflow as a distribution, replacing its draft (the bank page's Book as distribution). Name the partner who received the wire (lpEntityId), or give perLp, explicit amounts by LP entity id that total the outflow (what a waterfall split supplies). Each partner's amount settles their declared, unpaid distribution first (Dr the payable / Cr cash); only what exceeds it reduces their capital (Dr their capital / Cr cash). There is no pro-rata fallback: declare a fund-wide distribution first, then the wires settle it. Writes a draft; post it with post_bank_transaction.",
    scope: 'write',
    accessDomain: 'lp_capital',
    inputSchema: {
      type: 'object',
      required: ['bankTransactionId'],
      properties: {
        bankTransactionId: { type: 'string' },
        lpEntityId: { type: 'string', description: 'The one partner the payment went to.' },
        perLp: { type: 'object', additionalProperties: { type: 'number' }, description: '{ lpEntityId: amount } — must total the outflow.' },
      },
    },
  },
  {
    name: 'auto_match_bank_capital',
    description: "Settle drafted bank rows against DECLARED capital calls (receivable 1300) and distributions (payable 2300), inferring the partner from the amount and the wire reference they gave when acknowledging the notice (the bank page's Auto-match). Books each match as a DRAFT settlement and links the row; never posts. Returns matched, ambiguous (several partners owe that amount: the candidates are listed, so ask the person or use book_capital_call / book_distribution_from_bank with the partner) and an unmatched count. Pass bankTransactionIds to limit it; omit for every drafted row.",
    scope: 'write',
    accessDomain: 'lp_capital',
    inputSchema: {
      type: 'object',
      properties: {
        bankTransactionIds: { type: 'array', items: { type: 'string' }, maxItems: 500 },
      },
    },
  },
  {
    name: 'bank_call_candidates',
    description: 'Capital-call entries already on the books that no bank row is linked to yet, with the cash each brought in: the entries a bank inflow can be linked to with link_bank_transaction.',
    scope: 'read',
    accessDomain: 'lp_capital',
    inputSchema: EMPTY_SCHEMA,
  },
  {
    name: 'link_bank_transaction',
    description: "Link a bank row to a journal entry already recorded for it (the bank page's Link), instead of booking a second one: the row's auto-draft is retired, the entry is posted if it is a draft, and the row is marked reconciled. Refuses a voided entry, an entry another bank row already claims, and an entry in a closed period. Find entries with bank_call_candidates or list_journal.",
    scope: 'write',
    inputSchema: {
      type: 'object',
      required: ['bankTransactionId', 'entryId'],
      properties: { bankTransactionId: { type: 'string' }, entryId: { type: 'string' } },
    },
  },
  {
    name: 'restore_bank_transaction',
    description: "Bring an ignored bank row back to draft, restoring its draft entry, so it can be re-pointed and posted (the bank page's Restore). Refused for an entry in a closed period and for an investment's entry.",
    scope: 'write',
    inputSchema: {
      type: 'object',
      required: ['bankTransactionId'],
      properties: { bankTransactionId: { type: 'string' } },
    },
  },
  {
    name: 'capital_settlements',
    description: "The money that has moved against a vehicle's capital calls (kind call) or distributions (kind distribution), by partner and date, and the settlement decisions already recorded: who has paid, and which wires settle which line.",
    scope: 'read',
    accessDomain: 'lp_capital',
    inputSchema: {
      type: 'object',
      required: ['kind'],
      properties: { kind: { type: 'string', enum: ['call', 'distribution'] } },
    },
  },
  {
    name: 'review_capital_settlement',
    description: "Record which wires settle one capital-call or distribution line (the settlements page's review): links are the journal entries that paid it and how much of each; separateRemainder leaves what is left of a wire as its own payment instead of folding it into this line. Use when a partner paid in several wires, or one wire covered several obligations.",
    scope: 'write',
    accessDomain: 'lp_capital',
    inputSchema: {
      type: 'object',
      required: ['kind', 'lineId', 'links', 'separateRemainder'],
      properties: {
        kind: { type: 'string', enum: ['call', 'distribution'] },
        lineId: { type: 'string', description: 'The capital-call or distribution line id.' },
        links: {
          type: 'array', maxItems: 50,
          items: { type: 'object', required: ['entryId', 'amount'], properties: { entryId: { type: 'string' }, amount: { type: 'number' } } },
        },
        separateRemainder: { type: 'boolean' },
      },
    },
  },
  {
    name: 'holding_k_ones',
    description: "The K-1s this vehicle's fund holdings owe it for a tax year: outstanding (the chase list), amended upstream, how many arrived, and whether the outstanding ones hold up closing the tax year. `holdings` lists every fund holding with its status and the K-1 amounts entered so far (null when none). The expectation comes from the holdings, so a new fund holding is on the list without anyone adding it.",
    scope: 'read',
    accessDomain: 'tax',
    accessFeature: 'tax_reporting',
    inputSchema: {
      type: 'object',
      required: ['taxYear'],
      properties: { taxYear: { type: 'integer' } },
    },
  },
  {
    name: 'mark_holding_k_one',
    description: "Record what became of a K-1 a fund holding owes this vehicle: received (with the date), amended, not_expected, or back to expected. companyId is the fund holding's company id (holding_k_ones lists them). With status received or amended, pass `amounts` to record what the K-1 says, box by box, as printed: income and gain signed (a loss negative), deductions (boxes 12, 13) and distributions (box 19) positive, Item L lines as reported. `amounts` replaces any amounts already recorded (a box left out is cleared); omit it to change only the status, or pass null to clear them. Recorded amounts become tax-book entries the next time the year's book-to-tax adjustments are posted on the Tax page, and flow by character to this fund's own K-1s.",
    scope: 'write',
    accessDomain: 'tax',
    accessFeature: 'tax_reporting',
    inputSchema: {
      type: 'object',
      required: ['companyId', 'taxYear', 'status'],
      properties: {
        companyId: { type: 'string' },
        taxYear: { type: 'integer' },
        status: { type: 'string', enum: ['expected', 'received', 'amended', 'not_expected'] },
        receivedDate: { type: 'string', description: 'YYYY-MM-DD' },
        reportedOrdinaryIncome: { type: 'number' },
        reportedCapitalGain: { type: 'number' },
        reportedEndingCapital: { type: 'number' },
        notes: { type: 'string' },
        amounts: {
          type: ['object', 'null'],
          description: 'The K-1 boxes, keyed as listed. Amounts in the fund currency.',
          additionalProperties: false,
          properties: Object.fromEntries(RECEIVED_K1_FIELDS.map(f => [f.key, {
            type: 'number',
            description: f.box === 'L' ? `Item L — ${f.label}` : `Box ${f.box} — ${f.label}`,
          }])),
        },
      },
    },
  },
  {
    name: 'tax_adjustments',
    description: "Preview a tax year's book-to-tax adjustments for this vehicle, as the Tax page shows them before posting: each proposed adjustment (unrealized appreciation, carry accrued on unrealized gains, organizational and syndication costs, the book realized gain on a fund holding's distributions), the lower-tier K-1 pass-through by holding, anything that could not be built and why, and any accounts the chart is missing. Nothing is written; post_tax_adjustments posts the same set.",
    scope: 'read',
    accessDomain: 'tax',
    accessFeature: 'tax_reporting',
    inputSchema: {
      type: 'object',
      required: ['taxYear'],
      properties: { taxYear: { type: 'integer' } },
    },
  },
  {
    name: 'post_tax_adjustments',
    description: "Post a tax year's book-to-tax adjustments to this vehicle's tax book (the Tax page's Post): the same set tax_adjustments previews, including each fund holding's K-1 pass-through. A previous run for the year is voided and replaced, so posting again after a K-1 or the books change is safe. Refused in a closed tax year, and when the chart is missing an account the run needs.",
    scope: 'write',
    accessDomain: 'tax',
    accessFeature: 'tax_reporting',
    inputSchema: {
      type: 'object',
      required: ['taxYear'],
      properties: {
        taxYear: { type: 'integer' },
        inceptionDate: { type: 'string', description: 'YYYY-MM-DD; the vehicle\'s inception, when organizational costs are amortized from a date the books do not show' },
      },
    },
  },
  {
    name: 'set_bank_transaction_account',
    description: "Re-point one drafted bank transaction's draft entry to a chart account by code (the bank page's account picker). A per-partner capital account (3100-<partner>) carries that partner onto the posting. A draft split across several accounts (e.g. a distribution spread over every partner) is refused unless replaceSplit is true, which replaces the split with one posting to this account.",
    scope: 'write',
    inputSchema: {
      type: 'object',
      required: ['bankTransactionId', 'accountCode'],
      properties: {
        bankTransactionId: { type: 'string' },
        accountCode: { type: 'string' },
        replaceSplit: { type: 'boolean', description: 'replace a multi-account split on the draft with one posting to accountCode (drafts only)' },
      },
    },
  },
  {
    name: 'ignore_bank_transaction',
    description: "Set aside a bank row that is not a cash movement of the vehicle, such as a money-market sweep or reinvestment, or a duplicate (the bank page's Ignore). Its draft entry is voided. A posted row can be ignored too, which voids its posted entry: give a reason, recorded on the audit trail. Refused inside a closed period; an investment's entry is left as it is.",
    scope: 'write',
    inputSchema: {
      type: 'object',
      required: ['bankTransactionId'],
      properties: {
        bankTransactionId: { type: 'string' },
        reason: { type: 'string', description: 'Why: required when the row is posted, since its entry is voided.' },
      },
    },
  },
  {
    name: 'unpost_bank_transaction',
    description: "Unpost a posted bank row (the bank page's Unpost): its entry goes back to draft and the row to drafted, so it can be re-pointed (set_bank_transaction_account) and posted again. Needs a reason, recorded on the audit trail. Refused inside a closed period (reopen it first) and for an investment's entry. Only an admin or the person who made the entry, as with unposting a journal entry.",
    scope: 'write',
    inputSchema: {
      type: 'object',
      required: ['bankTransactionId', 'reason'],
      properties: {
        bankTransactionId: { type: 'string' },
        reason: { type: 'string', description: 'Why it is being unposted.' },
      },
    },
  },
  {
    name: 'post_bank_transaction',
    description: "Post one drafted bank transaction's entry and mark the row reconciled (the bank page's Post). Refuses a voided entry or one dated in a closed period.",
    scope: 'write',
    inputSchema: {
      type: 'object',
      required: ['bankTransactionId'],
      properties: { bankTransactionId: { type: 'string' } },
    },
  },
  {
    name: 'post_drafts',
    description: "Post DRAFT journal entries in bulk (the journal's Post all): each is balance-checked, adopted into investment transactions where it touches an investment, and refused in a closed period. Pages: repeat with afterId = the returned cursor while hasMore. allocate: false posts WITHOUT partner allocations — only for a migration whose source books never split income by partner.",
    scope: 'write',
    inputSchema: {
      type: 'object',
      properties: {
        ids: { type: 'array', items: { type: 'string' }, description: 'post exactly these drafts (one shot)' },
        start: { type: 'string', description: 'ISO date; only drafts on or after it' },
        end: { type: 'string', description: 'ISO date; only drafts on or before it' },
        sourceType: { type: 'string', description: "only drafts with this source_type, e.g. 'quickbooks'" },
        afterId: { type: 'string', description: 'cursor from the previous call' },
        allocate: { type: 'boolean', description: 'default true; false skips the partner allocation' },
        book: { type: 'string', enum: ['actual', 'tax'], description: "default 'actual'. 'tax' posts tax-book drafts (an outside journal's tax-routed entries): no partner allocation, refused in a closed tax year" },
      },
    },
  },
  {
    name: 'edit_draft_entry',
    description:
      "Edit a DRAFT journal entry (the entry form's Save on a draft): replace its lines, and optionally its date, memo, reference, payee or adjusting flag. " +
      'postings is the WHOLE entry, every line, not a patch: each line names its account (accountCode, or accountId as list_journal returns it), a signed amount ' +
      '(debit positive, credit negative; the lines must sum to zero) and, for a line on a partner\'s capital, the partner (lpEntityId, from list_entities; null for none). ' +
      'Read the entry with list_journal first and send back every line, changed or not. A memo or reference left out stays as it is; null clears it. ' +
      'Refused for a posted entry (unpost it with unpost_entry first), in a closed period, or for an account or partner that is not this entity\'s. ' +
      'If the draft was derived from an investment transaction, that transaction is deleted and the edited lines are adopted when the draft is posted. ' +
      'It stays a draft: post it with post_drafts (ids: [entry_id]). From someone who can only propose, only their own proposals can be edited.',
    scope: 'write',
    proposable: true,
    inputSchema: {
      type: 'object',
      required: ['entry_id', 'postings'],
      properties: {
        entry_id: { type: 'string', description: 'The draft entry id, from list_journal or proposed_entries.' },
        entryDate: { type: 'string', description: 'ISO date YYYY-MM-DD; default: keep the current date' },
        memo: { type: ['string', 'null'] },
        reference: { type: ['string', 'null'], description: 'up to 80 characters' },
        vendorId: { type: ['string', 'null'], description: "the payee: one of the fund's vendors; null clears it; leave out to keep it" },
        adjusting: { type: 'boolean', description: 'mark as an adjusting entry; leave out to keep it' },
        sourceType: { type: 'string', description: 'leave out to keep the current source type' },
        postings: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            required: ['amount'],
            properties: {
              accountCode: { type: 'string', description: "this entity's account code" },
              accountId: { type: 'string', description: 'the account id, as list_journal returns it; used when accountCode is not given' },
              amount: { type: 'number', description: 'signed: debit positive, credit negative' },
              lpEntityId: { type: ['string', 'null'], description: 'the partner this line belongs to (an LP entity id); null or left out for none' },
            },
          },
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'discard_drafts',
    description: "Void DRAFT journal entries in bulk (the journal's Discard): drafts the user does not want, such as a duplicate import or a wrong categorization. Drafts only: a posted entry is never touched, and an entry in a closed period is skipped with its reason. Give ids for exactly those drafts, or a window (start/end, sourceType) for every draft in it; pages: repeat with afterId = the returned cursor while hasMore.",
    scope: 'write',
    inputSchema: {
      type: 'object',
      properties: {
        ids: { type: 'array', items: { type: 'string' }, description: 'discard exactly these drafts (one shot)' },
        start: { type: 'string', description: 'ISO date; only drafts on or after it' },
        end: { type: 'string', description: 'ISO date; only drafts on or before it' },
        sourceType: { type: 'string', description: "only drafts with this source_type, e.g. 'quickbooks'" },
        afterId: { type: 'string', description: 'cursor from the previous call' },
        book: { type: 'string', enum: ['actual', 'tax'], description: "default 'actual'. 'tax' discards tax-book drafts (an outside journal's tax-routed entries)" },
      },
    },
  },
  {
    name: 'list_bank_transactions',
    description: 'List staged bank transactions and their status (unmatched / drafted / reconciled / ignored), newest first, one page at a time. Returns { rows, total, hasMore, nextCursor }: when hasMore is true the list is INCOMPLETE — call again with cursor = nextCursor.',
    scope: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Transactions per page (default 500, max 1000)' },
        cursor: { type: 'string', description: 'nextCursor from the previous page' },
        status: { type: 'string', enum: ['unmatched', 'drafted', 'reconciled', 'ignored'], description: 'only this status' },
        start: { type: 'string', description: 'ISO date; only transactions on or after it' },
        end: { type: 'string', description: 'ISO date; only transactions on or before it' },
      },
    },
  },
  {
    name: 'bank_reconciliation',
    description: 'Bank reconciliation summary: ledger cash vs the bank feed, with the difference and unmatched count.',
    scope: 'read',
    inputSchema: EMPTY_SCHEMA,
  },
  {
    name: 'run_waterfall',
    description: 'Compute a European carried-interest waterfall for a distribution (pure calc; does not post).',
    scope: 'read',
    // Carry. Pure calc or not, the answer IS the GP's economics.
    accessDomain: 'gp_economics',
    inputSchema: {
      type: 'object',
      required: ['distributable', 'terms', 'state'],
      properties: {
        distributable: { type: 'number' },
        terms: { type: 'object', properties: { carryRate: { type: 'number' }, catchUpRate: { type: 'number' } } },
        state: {
          type: 'object',
          properties: {
            contributedCapital: { type: 'number' },
            returnedCapital: { type: 'number' },
            preferredPaid: { type: 'number' },
            preferredTarget: { type: 'number' },
            gpCarryPaid: { type: 'number' },
          },
        },
      },
    },
  },
  // An entity's governing documents (LPA, operating agreement, side letters). Same files and
  // indexing as the entity's Documents page; see lib/entity-documents/agent.ts.
  {
    name: 'list_entity_documents',
    description: "List the entity's governing documents (LPA, operating agreement, side letters, amendments) with kind, title, effective date and text-extraction status.",
    scope: 'read',
    inputSchema: EMPTY_SCHEMA,
  },
  {
    name: 'entity_document_upload_url',
    description: 'Start uploading a governing document of any size up to 25 MB: returns a signed URL to PUT the file bytes to, and the storagePath to pass to add_entity_document afterwards. ' +
      'Never ask the person to paste or attach the file in chat: ask them for its path in a folder, PUT it from there ' +
      '(curl -X PUT -H "Content-Type: <type>" --data-binary @"<path>" "<signedUrl>"), then call add_entity_document. The URL expires in 2 hours.',
    scope: 'write',
    runsDirectly: true,
    inputSchema: {
      type: 'object',
      required: ['fileName'],
      properties: {
        fileName: { type: 'string', description: 'e.g. "Northwind Holdings LP - LPA.pdf"' },
        sizeBytes: { type: 'number', description: 'file size, checked against the 25 MB limit' },
      },
    },
  },
  {
    name: 'add_entity_document',
    description: "Store a governing document on the entity's Documents page and index its text so it can be searched and quoted. Pass storagePath from entity_document_upload_url, or contentBase64 for a file under 3 MB.",
    scope: 'write',
    inputSchema: {
      type: 'object',
      required: ['fileName'],
      properties: {
        fileName: { type: 'string' },
        storagePath: { type: 'string', description: 'from entity_document_upload_url, after the file was PUT there' },
        contentBase64: { type: 'string', description: 'the file itself, base64; under 3 MB only' },
        contentType: { type: 'string', description: 'e.g. application/pdf' },
        kind: { type: 'string', enum: ['lpa', 'operating_agreement', 'side_letter', 'amendment', 'other'], description: 'default other' },
        title: { type: 'string', description: 'default the file name' },
        effectiveDate: { type: 'string', description: 'ISO date YYYY-MM-DD the document is dated or effective' },
      },
    },
  },
]
