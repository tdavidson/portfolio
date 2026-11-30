// Pure metadata for the LP REPORTING agent tools. NO server imports (the Settings key UI
// lists these). Handlers live in lp-tools.ts.
//
// THE THING TO UNDERSTAND BEFORE READING THESE: the fund has TWO producers of LP figures,
// with identical row shapes and different meanings.
//
//   • A SNAPSHOT (`lp_snapshots` + `lp_investments`) is a frozen, hand-imported
//     spreadsheet: what the administrator reported as of a date. Immutable by convention.
//   • The LIVE report is derived from the books on demand, as of any date, and is never
//     written down.
//
// They can disagree, and when they do that disagreement is itself the interesting fact —
// it is a reconciliation break. So no tool here quietly picks one for you: `lp_snapshot`
// reads the stored figures, `lp_live_report` derives them, and `lp_reconcile_snapshot`
// diffs the two. A single `get_lp_numbers` tool would have to choose, and would be wrong
// half the time without saying so.

import { CHARACTER_SCHEMA, CHARGE_SCHEMA, PAYMENT_SCHEMA } from '@/lib/pending-actions/register-extras-schema'
import type { AgentToolMeta } from '@/lib/accounting/agent-tools-manifest'

const VEHICLE = { type: 'string', description: 'The vehicle (portfolio_group) — e.g. the fund or an SPV. Use list_vehicles to see them.' }
const LP = { type: 'string', description: 'LP entity id, or the investor/entity name (matched case-insensitively).' }

export const LP_TOOL_MANIFEST: AgentToolMeta[] = [
  {
    name: 'lp_list_snapshots',
    description: 'List the stored LP snapshots — each is a frozen set of LP figures as of a date, as reported by the administrator.',
    scope: 'read',
    domain: 'lp',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'lp_snapshot',
    description:
      'Pull the LP figures held in a stored snapshot: per investor and vehicle — commitment, called, paid-in, distributions, NAV, ' +
      'DPI, RVPI, TVPI, IRR. These are the STORED numbers as imported. For what the books say right now, use lp_live_report.',
    scope: 'read',
    domain: 'lp',
    inputSchema: {
      type: 'object',
      properties: {
        snapshot: { type: 'string', description: 'Snapshot id or name. Omit for the most recent snapshot.' },
        lp: { type: 'string', description: 'Optional: only this investor or entity.' },
        vehicle: { type: 'string', description: 'Optional: only this vehicle.' },
      },
    },
  },
  {
    name: 'lp_live_report',
    description:
      'LP positions derived LIVE from the ledger as of a date (default today): commitment, called, paid-in, distributions, NAV, ' +
      'DPI, RVPI, TVPI, IRR per investor and vehicle. This is computed from the books, not from a stored snapshot, so it reflects ' +
      'everything posted to date. Associate/GP vehicles are exploded into their members.',
    scope: 'read',
    domain: 'lp',
    inputSchema: {
      type: 'object',
      properties: {
        as_of: { type: 'string', description: 'Optional ISO date (YYYY-MM-DD). Defaults to today.' },
        lp: { type: 'string', description: 'Optional: only this investor or entity.' },
        vehicle: { type: 'string', description: 'Optional: only this vehicle.' },
      },
    },
  },
  {
    name: 'lp_reconcile_snapshot',
    description:
      'Diff a stored snapshot against what the ledger says live, as of the snapshot date. Surfaces every LP whose figures differ, ' +
      'plus rows present in one and not the other. A quick look; to check a quarter\'s administrator package and keep the result, ' +
      'use statement_review_run (and reconciliation_status for every vehicle at once).',
    scope: 'read',
    domain: 'lp',
    inputSchema: {
      type: 'object',
      properties: { snapshot: { type: 'string', description: 'Snapshot id or name. Omit for the most recent.' } },
    },
  },
  {
    name: 'lp_capital_summary',
    description:
      "Per-LP capital position in one vehicle straight from the books: commitment, called, funded, outstanding (uncalled), " +
      'unfunded receivable, and capital-account ending balance.',
    scope: 'read',
    domain: 'lp',
    inputSchema: { type: 'object', properties: { vehicle: VEHICLE }, required: ['vehicle'] },
  },
  {
    name: 'lp_statement',
    description:
      'One LP\'s capital-account statement in a vehicle: the roll-forward (beginning, contributions, distributions, fees, expenses, ' +
      'gains, carry, ending) in three columns (the period, year to date, inception to date), the commitment summary ' +
      '(commitment, capital called per column, remaining to be called, ownership, ending capital), and the period\'s transactions ' +
      'with a running balance. Pass basis for a cost-basis or contributions-and-income statement; off fair value the result ' +
      'includes basis_footing (fair-value ending, the excluded lines inception to date, and this ending).',
    scope: 'read',
    domain: 'lp',
    inputSchema: {
      type: 'object',
      properties: {
        vehicle: VEHICLE,
        lp: LP,
        start: { type: 'string', description: 'Optional period start (YYYY-MM-DD). Omit for since-inception.' },
        end: { type: 'string', description: 'Optional period end (YYYY-MM-DD).' },
        basis: { type: 'string', enum: ['fair_value', 'cost', 'cash_only'], description: 'The basis: fair_value (the books as they stand, marks included), cost (leaves out unrealized appreciation and its FX translation; realized gains stay) or cash_only (contributions, distributions, fees, expenses and operating income only; no realized or unrealized gains or losses). Default: the vehicle\'s default basis, which is fair_value unless set.' },
      },
      required: ['vehicle', 'lp'],
    },
  },
  {
    name: 'lp_statement_pdf',
    description:
      'A download link to one LP\'s capital account statement as a PDF — the same document the app produces: ' +
      'the roll-forward for the period and since inception, ownership, and the contributions and distributions. ' +
      'Use when the user asks for the statement as a file, to send, or to download. The link works for an hour; ' +
      'give it to the user as a link. Call this again every time the document is asked for — never re-share a link ' +
      'from earlier in the conversation, which has likely expired. A statement is per LP entity and per vehicle.',
    scope: 'read',
    domain: 'lp',
    inputSchema: {
      type: 'object',
      properties: {
        vehicle: VEHICLE,
        lp: LP,
        period: { type: 'string', enum: ['this_quarter', 'last_quarter', 'ytd', 'prior_year', 'itd'], description: 'The statement period. Default last_quarter. Or pass start and end.' },
        start: { type: 'string', description: 'Custom period start (YYYY-MM-DD).' },
        end: { type: 'string', description: 'Custom period end (YYYY-MM-DD).' },
        basis: { type: 'string', enum: ['fair_value', 'cost', 'cash_only'], description: 'The basis: fair_value (the books as they stand, marks included), cost (leaves out unrealized appreciation and its FX translation; realized gains stay) or cash_only (contributions, distributions, fees, expenses and operating income only; no realized or unrealized gains or losses). Default: the vehicle\'s default basis, which is fair_value unless set.' },
      },
      required: ['vehicle', 'lp'],
    },
  },
  {
    name: 'lp_report_card_pdf',
    description:
      'A download link to an investor\'s LP report card as a PDF: their positions across every vehicle aggregated, with every ' +
      'investor grouped under them on the LPs page (a child investor gives its parent\'s card) — ' +
      'commitment, paid-in, distributions, NAV, DPI, TVPI and IRR per vehicle and in total — on current figures, or as of a date. ' +
      'Use when the user asks for an investor\'s report, report card or summary as a file. The link works for an hour; ' +
      'give it to the user as a link. Call this again every time the document is asked for — never re-share a link ' +
      'from earlier in the conversation, which has likely expired.',
    scope: 'read',
    domain: 'lp',
    inputSchema: {
      type: 'object',
      properties: {
        investor: { type: 'string', description: 'The investor (or one of their entities), by name, alternate name or id.' },
        as_of: { type: 'string', description: 'Figures as of this date (YYYY-MM-DD). Omit for current figures.' },
      },
      required: ['investor'],
    },
  },
  {
    name: 'lp_report_cards_zip',
    description:
      'A download link to many investors\' LP report cards at once: a ZIP with one PDF per investor, the same card ' +
      'lp_report_card_pdf gives for one. The fund\'s figures are built once for the whole batch, so use this rather than ' +
      'calling lp_report_card_pdf for each investor. Leave out `investors` for every investor the user can see. ' +
      'The link works for an hour; give it to the user as a link. Call this again every time the documents are asked ' +
      'for — never re-share a link from earlier in the conversation.',
    scope: 'read',
    domain: 'lp',
    inputSchema: {
      type: 'object',
      properties: {
        investors: { type: 'array', items: { type: 'string' }, description: 'The investors (or one of their entities), by name, alternate name or id. Omit for every investor. One PDF per group: investors grouped under a parent share its card.' },
        as_of: { type: 'string', description: 'Figures as of this date (YYYY-MM-DD). Omit for current figures.' },
      },
    },
  },
  {
    name: 'lp_capital_calls',
    description: 'The capital calls issued in a vehicle: date, description, total, and each LP\'s share.',
    scope: 'read',
    domain: 'lp',
    inputSchema: { type: 'object', properties: { vehicle: VEHICLE }, required: ['vehicle'] },
  },
  {
    name: 'issue_capital_call',
    description:
      'Ask for a capital call to be issued in a vehicle: split across its partners pro-rata by commitment, or with per-LP ' +
      'amounts in lines (a per-LP call). It can collect other charges with the call and record payments already made; ' +
      'money partners sent ahead of the call is applied to their lines, as in the app. ' +
      'Always staged, from any connection: an admin reviews the preview (each partner\'s share, the purposes, the due date ' +
      'against the LPA notice period) and approves it in the app. Give the purposes with amounts that add up to total, and ' +
      'a dueDate only if the user stated one. Once issued, preview_call_notices and publish_call_notices put the notices in ' +
      'the partners\' portals.',
    scope: 'write',
    domain: 'lp',
    accessDomain: 'lp_capital',
    stagesAs: 'issue_capital_call',
    // The pending action's own schema (lib/pending-actions/registry.ts), with the vehicle required
    // here because a non-ledger tool must declare it; registry.test.ts keeps the two in step.
    inputSchema: {
      type: 'object',
      required: ['vehicle', 'callDate', 'total'],
      properties: {
        vehicle: VEHICLE,
        callDate: { type: 'string', description: 'YYYY-MM-DD.' },
        description: { type: 'string' },
        total: { type: 'number', description: 'Fund-wide amount to split pro-rata by commitment.' },
        dueDate: { type: 'string', description: 'YYYY-MM-DD the capital is due. Never assumed: omit it if the user gave none.' },
        purposes: {
          type: 'array',
          description: 'What the call is for, with amounts that add up to total. Shown on each LP notice.',
          items: {
            type: 'object',
            required: ['category', 'amount'],
            properties: {
              category: { type: 'string', enum: ['investment', 'management_fee', 'fund_expense', 'other'] },
              amount: { type: 'number' },
              description: { type: 'string' },
              basis: { type: 'string', description: 'Management fee: rate, base and period, as the user stated them. Never invented.' },
              date: { type: 'string', description: 'YYYY-MM-DD the money is needed for this purpose, e.g. a closing.' },
            },
          },
        },
        lines: {
          type: 'array',
          description: 'Per-LP amounts instead of the pro-rata split (a per-LP call). They must add up to total. Omit for pro-rata.',
          items: {
            type: 'object',
            required: ['lp', 'amount'],
            properties: { lp: { type: 'string', description: 'LP entity id or name.' }, amount: { type: 'number' } },
          },
        },
        charges: CHARGE_SCHEMA('charge', 'Other amounts partners owe, collected with the call (posted to the account given).'),
        payments: PAYMENT_SCHEMA,
        noticePeriodDays: { type: 'number', description: "The LPA notice period the user stated. The vehicle's recorded term is checked as well." },
        noticePeriodBasis: { type: 'string', enum: ['calendar', 'business'] },
        statedPartners: {
          type: 'array',
          description: 'LP figures the user stated (a commitment, or a % of the fund). Checked against the register and flagged when they differ; never used for the split.',
          items: {
            type: 'object',
            required: ['lp'],
            properties: {
              lp: { type: 'string', description: 'LP entity id or name.' },
              commitment: { type: 'number' },
              sharePct: { type: 'number', description: 'Percent of the fund, 0 to 100.' },
            },
          },
        },
      },
    },
  },
  {
    name: 'list_distributions',
    description:
      'The distributions declared in a vehicle, newest first, from the register: date, description, total, how it was split ' +
      '(waterfall, pro-rata or manual), the tiers, the K-1 character, paid and unpaid, whether someone has signed off the ' +
      'calculation, and each partner\'s line: the distribution on their capital (with its return of capital, preferred return ' +
      'and profit where the declaration stored them) and any carried interest, each separately.',
    scope: 'read',
    domain: 'lp',
    accessDomain: 'lp_capital',
    inputSchema: { type: 'object', properties: { vehicle: VEHICLE }, required: ['vehicle'] },
  },
  {
    name: 'preview_distribution',
    description:
      'How a fund-wide distribution would be split, writing nothing: through the vehicle\'s own waterfall terms and capital ' +
      '(the same preview the Capital accounts page shows), or pro-rata by capital. Returns each LP line with its return of ' +
      'capital, preferred return and profit, the GP\'s own capital and its carried interest as separate lines, the tiers, where ' +
      'the waterfall stood before and after, the suggested K-1 character, the checks (does it tie, which terms, is there the ' +
      'cash, earlier distributions unpaid, the waterfall\'s own warnings) and a link to the calculation as a workbook. Use it to ' +
      'audit a split against the LPA (waterfall_terms, extract_lpa_terms). declare_distribution declares it.',
    scope: 'read',
    domain: 'lp',
    accessDomain: 'lp_capital',
    inputSchema: {
      type: 'object',
      required: ['vehicle', 'total'],
      properties: {
        vehicle: VEHICLE,
        total: { type: 'number', description: 'Fund-wide amount to distribute.' },
        asOf: { type: 'string', description: 'YYYY-MM-DD the distribution would be dated. Default today.' },
        method: { type: 'string', enum: ['waterfall', 'pro_rata'], description: 'Default waterfall (falls back to pro-rata when the vehicle has no carry terms).' },
      },
    },
  },
  {
    name: 'declare_distribution',
    description:
      'Ask for a fund-wide distribution to be declared in a vehicle, split through its waterfall (or pro-rata), or with ' +
      'hand-typed per-LP amounts in lines (no waterfall, no carry lines), with optional deductions, payments already made and the K-1 character. Always staged, ' +
      'from any connection: an admin reviews the split, the GP\'s capital and carry lines, and the checks, and approves it. On ' +
      'approval the split is worked out again from the live books, and refused while a check is a blocker. Call ' +
      'preview_distribution first and show the user what it returns. Declaring posts each partner\'s capital to Distributions ' +
      'payable; notices and payments follow.',
    scope: 'write',
    domain: 'lp',
    accessDomain: 'lp_capital',
    stagesAs: 'declare_distribution',
    inputSchema: {
      type: 'object',
      required: ['vehicle', 'distributionDate', 'total'],
      properties: {
        vehicle: VEHICLE,
        distributionDate: { type: 'string', description: 'YYYY-MM-DD.' },
        total: { type: 'number', description: 'Fund-wide amount to distribute.' },
        description: { type: 'string' },
        method: { type: 'string', enum: ['waterfall', 'pro_rata'], description: 'Default waterfall. pro_rata only where the LPA treats this distribution that way.' },
        lines: {
          type: 'array',
          description: 'Hand-typed per-LP amounts instead of a computed split: no waterfall, no carry lines. They must add up to total.',
          items: {
            type: 'object',
            required: ['lp', 'amount'],
            properties: { lp: { type: 'string', description: 'LP entity id or name.' }, amount: { type: 'number' } },
          },
        },
        deductions: CHARGE_SCHEMA('deduction', 'Fees, tax withheld or an unpaid call netted off what partners are owed (posted to the account given).'),
        payments: PAYMENT_SCHEMA,
        character: CHARACTER_SCHEMA,
      },
    },
  },
  {
    name: 'distribution_workbook',
    description:
      'A distribution\'s calculation as an Excel workbook, by link: the terms, the tiers, the waterfall\'s position before and ' +
      'after, each partner\'s line as return of capital, preferred return, profit and carried interest, deductions, net and paid, ' +
      'the K-1 character, the checks and the sign-off. Pass distributionId for a declared one (list_distributions), or total ' +
      '(and asOf, method) for a preview. Writes nothing. The link opens for an hour, for this member only.',
    scope: 'read',
    domain: 'lp',
    accessDomain: 'lp_capital',
    inputSchema: {
      type: 'object',
      required: ['vehicle'],
      properties: {
        vehicle: VEHICLE,
        distributionId: { type: 'string', description: 'A declared distribution, from list_distributions.' },
        total: { type: 'number', description: 'For a preview: the amount to distribute.' },
        asOf: { type: 'string', description: 'For a preview: YYYY-MM-DD. Default today.' },
        method: { type: 'string', enum: ['waterfall', 'pro_rata'] },
      },
    },
  },
  {
    name: 'distribution_admin_check',
    description:
      "Check the administrator's distribution file against the books before anyone is paid: each partner's distribution, " +
      'carried interest and (when the file gives them) return of capital, preferred return and profit, with the likely cause ' +
      'of each difference read from the carry terms. Pass distributionId for a declared distribution (the result is kept with ' +
      'it), or leave it out to check against a preview at asOf (total defaults to the file\'s). Give the file as csv text, or ' +
      'as rows. Changes no entries.',
    scope: 'write',
    domain: 'lp',
    accessDomain: 'lp_capital',
    inputSchema: {
      type: 'object',
      required: ['vehicle'],
      properties: {
        vehicle: VEHICLE,
        distributionId: { type: 'string', description: 'A declared distribution, from list_distributions.' },
        csv: { type: 'string', description: 'The file as CSV: a partner column (Partner, Investor or Name, or a partner id) and Gross or Net, with Carry, Return of capital, Preferred and Profit if it has them.' },
        rows: {
          type: 'array',
          description: 'The file as rows instead of csv.',
          items: {
            type: 'object',
            required: ['name'],
            properties: {
              name: { type: 'string' },
              externalId: { type: 'string', description: "The administrator's id for the partner." },
              amount: { type: 'number', description: 'Gross distribution to the partner, carried interest excluded.' },
              net: { type: 'number', description: 'What is wired after deductions, when the file gives no gross.' },
              carry: { type: 'number', description: 'Carried interest paid to this partner.' },
              returnOfCapital: { type: 'number' },
              preferred: { type: 'number' },
              profit: { type: 'number' },
            },
          },
        },
        file_name: { type: 'string' },
        total: { type: 'number', description: 'For a preview: the amount distributed. Default: the file total.' },
        asOf: { type: 'string', description: 'For a preview: YYYY-MM-DD. Default today.' },
        method: { type: 'string', enum: ['waterfall', 'pro_rata'] },
      },
    },
  },
  {
    name: 'distribution_sign_off',
    description:
      'Record that the person you are working with reviewed a declared distribution\'s calculation (against the waterfall and ' +
      'the LPA), with an optional note, or withdraw that sign-off with clear. It is recorded in their name, so call it only when ' +
      'they say they have reviewed it, never on your own review. Nothing is gated on it; it shows on the Capital accounts page ' +
      'and in the workbook.',
    scope: 'write',
    domain: 'lp',
    accessDomain: 'lp_capital',
    inputSchema: {
      type: 'object',
      required: ['vehicle', 'distributionId'],
      properties: {
        vehicle: VEHICLE,
        distributionId: { type: 'string', description: 'From list_distributions.' },
        note: { type: 'string', description: 'What they checked.' },
        clear: { type: 'boolean', description: 'Withdraw the sign-off instead.' },
      },
    },
  },
  {
    name: 'void_distribution',
    description:
      'Ask for a declared distribution to be voided: its declaration entries come off the books (voided, or reversed and ' +
      'posted on reverseDate when the declaration sits in a closed period) and the register row is kept, marked void, so it ' +
      'no longer lists, notices or counts on a statement. Always staged for an admin to approve. Refused while anything has ' +
      'been paid against it: void or reverse those payment entries first (capital_settlements, kind distribution, lists them; ' +
      'void_entry or reverse_entry undoes one). A payment booked out of capital by mistake is undone the same way. Give a reason.',
    scope: 'write',
    domain: 'lp',
    accessDomain: 'lp_capital',
    stagesAs: 'void_distribution',
    inputSchema: {
      type: 'object',
      required: ['vehicle', 'distributionId', 'reason'],
      properties: {
        vehicle: VEHICLE,
        distributionId: { type: 'string', description: 'From list_distributions.' },
        reason: { type: 'string', description: 'Why it is being voided. Recorded with who approved it.' },
        reverseDate: { type: 'string', description: 'YYYY-MM-DD in an open period. Only when the declaration is in a closed period: reverse it on this date instead of voiding it.' },
      },
    },
  },
  {
    name: 'lp_bank_details',
    description:
      'Each partner\'s bank details for distributions in a vehicle, masked: beneficiary, bank, the last four digits of the ' +
      'account and routing numbers, SWIFT, reference, and whether they were verified by callback (who, when, the callback ' +
      'note) or are waiting for it. Full numbers are never returned here; an admin reveals them in the app, and the payout ' +
      'sheet prints verified ones. Bank details are entered and verified in the app (Capital accounts → Partner bank details).',
    scope: 'read',
    domain: 'lp',
    accessDomain: 'lp_capital',
    inputSchema: { type: 'object', properties: { vehicle: VEHICLE }, required: ['vehicle'] },
  },
  {
    name: 'request_bank_details',
    description:
      'Ask partners by email for their bank details for distributions: at their portal account, or the contact or notice ' +
      'email on file when they have none. The email says how to send them and that the fund confirms every set by calling ' +
      'a number it already holds and never changes them on an email. Partners with verified details are left out unless ' +
      'includeVerified. Always staged; an admin approves it, seeing who would be emailed about which entities.',
    scope: 'write',
    domain: 'lp',
    accessDomain: 'lp_capital',
    stagesAs: 'request_bank_details',
    inputSchema: {
      type: 'object',
      required: ['vehicle'],
      properties: {
        vehicle: VEHICLE,
        lpEntityIds: { type: 'array', items: { type: 'string' }, description: 'Only these partners. Omit for every partner without verified details.' },
        message: { type: 'string', description: 'Replaces the opening line. The how-to and the fraud warning are always included.' },
        includeVerified: { type: 'boolean', description: 'Also ask partners whose details are verified to re-confirm them.' },
      },
    },
  },
  {
    name: 'distribution_payout_sheet',
    description:
      'The payout sheet for a declared distribution, by link (Excel): each partner\'s capital and carry, gross, deductions, ' +
      'net, paid and left to pay, with their verified bank details in full, and what to check before paying (no details, ' +
      'not verified, changed close to the payment). Admins only; the link opens for an hour for this member, the file goes ' +
      'to their browser and not into the chat, and each export is logged.',
    scope: 'read',
    domain: 'lp',
    accessDomain: 'lp_capital',
    inputSchema: {
      type: 'object',
      required: ['vehicle', 'distributionId'],
      properties: { vehicle: VEHICLE, distributionId: { type: 'string', description: 'A declared distribution, from list_distributions.' } },
    },
  },
  {
    name: 'preview_distribution_notices',
    description:
      "What publishing a declared distribution's notices would do, and with email who each would be emailed to, before " +
      'anything goes out: one notice per partner (the GP\'s distribution on capital and carried interest shown apart), whether ' +
      'their portal already holds it, the recipient (portal account, or the contact or notice email with the PDF attached when ' +
      'they have none), a link to each notice as a DRAFT PDF, and what is missing or wrong. Show the user all of it. Only if ' +
      'they confirm, call publish_distribution_notices with the same inputs and the previewToken.',
    scope: 'read',
    domain: 'lp',
    accessDomain: 'lp_relations',
    accessFeature: 'lp_portal',
    inputSchema: {
      type: 'object',
      required: ['vehicle', 'distributionId'],
      properties: {
        vehicle: VEHICLE,
        distributionId: { type: 'string', description: 'The declared distribution, from list_distributions.' },
        lpEntityIds: { type: 'array', items: { type: 'string' }, description: 'Only these partners. Omit for every partner on the distribution.' },
        email: {
          type: 'object',
          description: 'Preview emailing them too. Omit to publish to the portal only.',
          properties: {
            delivery: { type: 'string', enum: ['link', 'attachment', 'both'], description: 'Default attachment.' },
            subject: { type: 'string' },
            message: { type: 'string' },
          },
        },
      },
    },
  },
  {
    name: 'publish_distribution_notices',
    description:
      "Ask for a declared distribution's notices to be published to the partners and, with email, emailed to them. Call " +
      'preview_distribution_notices first, show the user what it returns, and call this only after they confirm, with the same ' +
      'inputs and its previewToken. Always staged, from any connection. An admin approves it: from their chat with ' +
      'approve_action, only on their explicit yes, or in the app, opening the notices and confirming twice. A script\'s key ' +
      'cannot approve it.',
    scope: 'write',
    domain: 'lp',
    accessDomain: 'lp_relations',
    accessFeature: 'lp_portal',
    stagesAs: 'publish_distribution_notices',
    inputSchema: {
      type: 'object',
      required: ['vehicle', 'distributionId', 'previewToken'],
      properties: {
        vehicle: VEHICLE,
        distributionId: { type: 'string', description: 'The declared distribution, from list_distributions.' },
        lpEntityIds: { type: 'array', items: { type: 'string' }, description: 'Only these partners, as previewed.' },
        email: {
          type: 'object',
          description: 'Also email them, exactly as previewed. Omit to publish to the portal only.',
          properties: {
            delivery: { type: 'string', enum: ['link', 'attachment', 'both'] },
            subject: { type: 'string' },
            message: { type: 'string' },
          },
        },
        previewToken: { type: 'string', description: 'From preview_distribution_notices, for exactly these notices and this email.' },
      },
    },
  },
  {
    name: 'test_notice_email',
    description:
      "Send a test of a capital call's or declared distribution's notice email to the person's own sign-in email: one partner's " +
      'email exactly as it would go out, with that partner\'s notice attached as a DRAFT PDF and a banner naming who the real ' +
      'one goes to. Nothing is published, shared, logged or sent to any LP, so it needs no confirmation. Use it before ' +
      'publish_call_notices or publish_distribution_notices when the person wants to see the email. Admin only.',
    scope: 'write',
    domain: 'lp',
    accessDomain: 'lp_relations',
    accessFeature: 'lp_portal',
    inputSchema: {
      type: 'object',
      required: ['vehicle', 'kind', 'id'],
      properties: {
        vehicle: VEHICLE,
        kind: { type: 'string', enum: ['capital_call', 'distribution'] },
        id: { type: 'string', description: 'The issued capital call or declared distribution.' },
        lpEntityIds: { type: 'array', items: { type: 'string' }, description: 'The test uses the first of these partners. Default: the first partner.' },
        delivery: { type: 'string', enum: ['link', 'attachment', 'both'], description: 'As the real send. Default attachment.' },
        subject: { type: 'string' },
        message: { type: 'string' },
      },
    },
  },
  {
    name: 'preview_call_notices',
    description:
      "What publishing an issued capital call's notices would do, before anything goes out: each partner's amount and share " +
      'from the register, whether their portal already holds the notice, who can open it, a link to each notice as a DRAFT PDF, ' +
      'and what is missing or wrong (wire instructions, a due date inside the LPA notice period, partners with no portal account). ' +
      'With email, who each would be emailed to (portal account, or the contact or notice email with the PDF attached). ' +
      'Show the user all of it. Only if they confirm, call publish_call_notices with the same inputs and the previewToken.',
    scope: 'read',
    domain: 'lp',
    accessDomain: 'lp_relations',
    accessFeature: 'lp_portal',
    inputSchema: {
      type: 'object',
      required: ['vehicle', 'callId'],
      properties: {
        vehicle: VEHICLE,
        callId: { type: 'string', description: 'The issued capital call, from lp_capital_calls.' },
        lpEntityIds: { type: 'array', items: { type: 'string' }, description: 'Only these partners. Omit for every partner on the call.' },
        email: {
          type: 'object',
          description: 'Preview emailing them too. Omit to publish to the portal only.',
          properties: {
            delivery: { type: 'string', enum: ['link', 'attachment', 'both'], description: 'Default attachment.' },
            subject: { type: 'string' },
            message: { type: 'string' },
          },
        },
      },
    },
  },
  {
    name: 'publish_call_notices',
    description:
      "Ask for an issued capital call's notices to be published to the partners' LP portals and, with email, emailed to them. " +
      'Call preview_call_notices first, show the user what it returns, and call this only after they confirm, with the same ' +
      'inputs and its previewToken. Always staged, from any ' +
      'connection. An admin approves it: from their chat with approve_action, only on their explicit yes to the staged change, ' +
      'or in the app, opening the notices and confirming twice. Approving returns published, reused and errors (and sent, ' +
      'failures and skipped with email). A script\'s key cannot approve it.',
    scope: 'write',
    domain: 'lp',
    accessDomain: 'lp_relations',
    accessFeature: 'lp_portal',
    stagesAs: 'publish_call_notices',
    inputSchema: {
      type: 'object',
      required: ['vehicle', 'callId', 'previewToken'],
      properties: {
        vehicle: VEHICLE,
        callId: { type: 'string', description: 'The issued capital call.' },
        lpEntityIds: { type: 'array', items: { type: 'string' }, description: 'Only these partners, as previewed. Omit for every partner.' },
        email: {
          type: 'object',
          description: 'Also email them, exactly as previewed. Omit to publish to the portal only.',
          properties: {
            delivery: { type: 'string', enum: ['link', 'attachment', 'both'] },
            subject: { type: 'string' },
            message: { type: 'string' },
          },
        },
        previewToken: { type: 'string', description: 'The previewToken preview_call_notices returned for exactly these notices and this email.' },
      },
    },
  },
  {
    name: 'preview_call_receipts',
    description:
      "What sending receipts for a capital call would do, before anything goes out: every funded line (received, when, what is " +
      'still outstanding, the last receipt sent), the lines a receipt would go to (default: those where money arrived after the ' +
      'last receipt), with email who each would be emailed to, and what is wrong. Show the user all of it. Only if they confirm, ' +
      'call send_call_receipts with the same inputs and the previewToken.',
    scope: 'read',
    domain: 'lp',
    accessDomain: 'lp_relations',
    accessFeature: 'lp_portal',
    inputSchema: {
      type: 'object',
      required: ['vehicle', 'callId'],
      properties: {
        vehicle: VEHICLE,
        callId: { type: 'string', description: 'The issued capital call, from lp_capital_calls.' },
        lineIds: { type: 'array', items: { type: 'string' }, description: 'Only these funded lines (from candidates). Omit for every line due a receipt.' },
        email: {
          type: 'object',
          description: 'Preview emailing them too. Omit to file in the portal only.',
          properties: {
            delivery: { type: 'string', enum: ['link', 'attachment', 'both'], description: 'Default attachment.' },
            subject: { type: 'string' },
            message: { type: 'string' },
          },
        },
      },
    },
  },
  {
    name: 'send_call_receipts',
    description:
      "Ask for receipts to be filed in the partners' LP portals for money received against a capital call and, with email, " +
      'emailed to them. Call preview_call_receipts first, show the user what it returns, and call this only after they confirm, ' +
      'with the same inputs and its previewToken. Always staged, from any connection. A person approves it: from their chat ' +
      'with approve_action, only on their explicit yes, or in the app. A script\'s key cannot approve it.',
    scope: 'write',
    domain: 'lp',
    accessDomain: 'lp_relations',
    accessFeature: 'lp_portal',
    stagesAs: 'send_call_receipts',
    inputSchema: {
      type: 'object',
      required: ['vehicle', 'callId', 'previewToken'],
      properties: {
        vehicle: VEHICLE,
        callId: { type: 'string', description: 'The issued capital call.' },
        lineIds: { type: 'array', items: { type: 'string' }, description: 'Only these funded lines, as previewed.' },
        email: {
          type: 'object',
          description: 'Also email them, exactly as previewed. Omit to file in the portal only.',
          properties: {
            delivery: { type: 'string', enum: ['link', 'attachment', 'both'] },
            subject: { type: 'string' },
            message: { type: 'string' },
          },
        },
        previewToken: { type: 'string', description: 'From preview_call_receipts, for exactly these receipts and this email.' },
      },
    },
  },
  {
    name: 'preview_lp_statements_publish',
    description:
      "What publishing capital account statements to the partners' LP portals would do, before anything goes out: the period " +
      'and basis, each partner with their commitment, called and funded figures, whether their portal can show it, and what ' +
      'blocks it (a period not closed, or a close not approved). Each statement is stored once and never changes after. Use ' +
      'lp_statement_pdf to show one partner\'s statement first. Show the user all of it. Only if they confirm, call ' +
      'publish_lp_statements with the same inputs and the previewToken; an admin approves that.',
    scope: 'read',
    domain: 'lp',
    accessDomain: 'lp_relations',
    accessFeature: 'lp_portal',
    inputSchema: {
      type: 'object',
      required: ['vehicle'],
      properties: {
        vehicle: VEHICLE,
        preset: { type: 'string', enum: ['this_quarter', 'last_quarter', 'ytd', 'prior_year', 'itd'], description: 'A period relative to today. Or give start and end.' },
        start: { type: 'string', description: 'YYYY-MM-DD; omit for inception.' },
        end: { type: 'string', description: 'YYYY-MM-DD.' },
        basis: { type: 'string', enum: ['fair_value', 'cost', 'cash_only'], description: "Default: the vehicle's statement basis." },
        lpEntityIds: { type: 'array', items: { type: 'string' }, description: 'Only these partners. Omit for every partner in the vehicle.' },
        force: { type: 'boolean', description: 'An interim statement for a period not closed and approved. Only when the user asks for one; recorded in the audit trail.' },
      },
    },
  },
  {
    name: 'publish_lp_statements',
    description:
      "Ask for capital account statements to be published to the partners' LP portals. Call preview_lp_statements_publish " +
      'first, show the user what it returns, and call this only after they confirm, with the same inputs and its previewToken. ' +
      'Always staged, from any connection. An admin approves it: from their chat with approve_action, only on their explicit ' +
      'yes, or in the app. A script\'s key cannot approve it.',
    scope: 'write',
    domain: 'lp',
    accessDomain: 'lp_relations',
    accessFeature: 'lp_portal',
    stagesAs: 'publish_lp_statements',
    inputSchema: {
      type: 'object',
      required: ['vehicle', 'previewToken'],
      properties: {
        vehicle: VEHICLE,
        preset: { type: 'string', enum: ['this_quarter', 'last_quarter', 'ytd', 'prior_year', 'itd'] },
        start: { type: 'string', description: 'YYYY-MM-DD.' },
        end: { type: 'string', description: 'YYYY-MM-DD.' },
        basis: { type: 'string', enum: ['fair_value', 'cost', 'cash_only'] },
        lpEntityIds: { type: 'array', items: { type: 'string' }, description: 'Only these partners, as previewed.' },
        force: { type: 'boolean', description: 'As previewed.' },
        previewToken: { type: 'string', description: 'From preview_lp_statements_publish, for exactly this request.' },
      },
    },
  },
  {
    name: 'lp_list_investors',
    description:
      'The fund\'s LPs. An investor (a person, family or institution) may hold through several legal entities; the positions are ' +
      'keyed on the entities, and this returns both levels so you can roll up correctly. Investors grouped under a parent (to join ' +
      'different names for one LP) are listed under it, as on the LPs page and the report cards; an investor\'s alternate name is also_known_as.',
    scope: 'read',
    domain: 'lp',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  // ---- The LP register's records. Writes: staged for approval from a chat, like every other write.
  // Investors and entities need an admin, as on the Investors page; profiles and corrections need
  // write on LP capital. Each runs the web route's own function (lib/lps/records.ts).
  {
    name: 'lp_commitments',
    description:
      'The commitment history of a vehicle: every increase, decrease and transfer, with its id, date, amount and memo, and each ' +
      'partner\'s commitment as of a date. Use the ids with lp_correct_commitment.',
    scope: 'read',
    domain: 'lp',
    inputSchema: {
      type: 'object',
      properties: {
        vehicle: VEHICLE,
        lp: { type: 'string', description: 'Optional: only this LP entity.' },
        as_of: { type: 'string', description: 'Optional: commitments as of this date (YYYY-MM-DD). Default today.' },
      },
      required: ['vehicle'],
    },
  },
  {
    name: 'lp_create_investor',
    description: 'Add an investor (a person, family or institution) to the LP register. Add their legal entities with lp_create_entity. Admin only.',
    scope: 'write',
    domain: 'lp',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        alternate_name: { type: 'string', description: 'Optional second name to find them by (the person behind an entity, or the entity behind a person). Search only.' },
      },
      required: ['name'],
    },
  },
  {
    name: 'lp_update_investor',
    description: 'Rename an investor, set its alternate name (a second name searches find it by), or set the investor it rolls up to (parent: it then shares the parent\'s report card). Admin only.',
    scope: 'write',
    domain: 'lp',
    inputSchema: {
      type: 'object',
      properties: {
        investor: { type: 'string', description: 'The investor, by name or id.' },
        name: { type: 'string', description: 'The new name.' },
        alternate_name: { type: 'string', description: 'The alternate name, or an empty string to clear it.' },
        parent: { type: 'string', description: 'The parent investor by name or id, or an empty string to clear it.' },
      },
      required: ['investor'],
    },
  },
  {
    name: 'lp_create_entity',
    description: 'Add a legal entity (the subscribing vehicle: a trust, an LLC, an IRA) under an investor. Commitments are recorded against entities. Admin only.',
    scope: 'write',
    domain: 'lp',
    inputSchema: {
      type: 'object',
      properties: {
        investor: { type: 'string', description: 'The investor it belongs to, by name or id.' },
        entity_name: { type: 'string' },
      },
      required: ['investor', 'entity_name'],
    },
  },
  {
    name: 'lp_update_entity',
    description: 'Rename an LP entity, or move it to another investor. Admin only.',
    scope: 'write',
    domain: 'lp',
    inputSchema: {
      type: 'object',
      properties: {
        lp: LP,
        name: { type: 'string', description: 'The new entity name.' },
        investor: { type: 'string', description: 'The investor to move it to, by name or id.' },
      },
      required: ['lp'],
    },
  },
  {
    name: 'lp_update_profile',
    description:
      'Update an LP entity\'s profile (the facts subscription documents are filled from) and its investor\'s relationship contact. ' +
      'Only the fields given change.',
    scope: 'write',
    domain: 'lp',
    inputSchema: {
      type: 'object',
      properties: {
        lp: LP,
        entity: {
          type: 'object',
          description: 'Entity facts: entity_type, formation_jurisdiction, address_line1, address_line2, city, region, postal_code, country, ' +
            'notice_email, signatories [{ name, title?, email? }], profile_notes, onboarding_excluded.',
        },
        contact: {
          type: 'object',
          description: 'The investor\'s relationship contact: contact_name, contact_email, contact_phone.',
        },
      },
      required: ['lp'],
    },
  },
  {
    name: 'lp_record_commitment',
    description:
      'Record a change to an LP\'s commitment in a vehicle after their admission: an increase (positive amount), a decrease ' +
      '(negative), or a transfer from another LP (from_lp, positive amount). For a new partner use add_partner. Admin only.',
    scope: 'write',
    domain: 'lp',
    inputSchema: {
      type: 'object',
      properties: {
        vehicle: VEHICLE,
        lp: LP,
        effective_date: { type: 'string', description: 'YYYY-MM-DD' },
        amount: { type: 'number' },
        from_lp: { type: 'string', description: 'For a transfer: the LP entity the commitment moves from.' },
        memo: { type: 'string' },
      },
      required: ['vehicle', 'lp', 'effective_date', 'amount'],
    },
  },
  {
    name: 'lp_correct_commitment',
    description:
      'Correct a recorded commitment event\'s date, amount or memo (its id from lp_commitments). Changing an amount needs a reason; ' +
      'a transfer\'s amount cannot be changed here.',
    scope: 'write',
    domain: 'lp',
    inputSchema: {
      type: 'object',
      properties: {
        vehicle: VEHICLE,
        event_id: { type: 'string' },
        effective_date: { type: 'string', description: 'YYYY-MM-DD' },
        amount: { type: 'number' },
        memo: { type: 'string' },
        reason: { type: 'string', description: 'Why, required to change an amount. Kept in the audit trail.' },
      },
      required: ['vehicle', 'event_id'],
    },
  },
]
