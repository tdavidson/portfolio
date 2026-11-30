// Pure metadata for the LP RELATIONS tools: the LP inbox, onboarding, the live report's audience and
// header, and the LP documents list. NO server imports (the Settings key UI lists these). Handlers
// live in lp-relations-tools.ts; the work they share with the web routes lives in lib/lps/.
//
// Each is gated as its route is (lib/access/route-domains.ts): LP relations behind the LP portal
// switch, except the live report header and footer, which are LP capital like api/lps/live-settings.
//
//   lp_messages                  → api/lps/messages (GET)
//   lp_message_reply             → api/lps/messages (POST); emails the LP
//   lp_message_status            → api/lps/messages (PATCH)
//   lp_onboarding                → api/lps/onboarding (GET)
//   lp_onboarding_review         → api/lps/onboarding (PATCH)
//   lp_onboarding_set_kinds      → api/lps/onboarding (PUT)
//   lp_onboarding_request        → api/lps/onboarding/request (POST); preview runs at once
//   lp_live_report_sharing       → api/lps/live-report/share (GET); admin-only, as the route
//   lp_share_live_report         → api/lps/live-report/share (POST); admin-only
//   lp_live_report_settings      → api/lps/live-settings (GET)
//   set_lp_live_report_settings  → api/lps/live-settings (PUT)
//   lp_documents                 → api/lps/documents (GET)
//   lp_delete_document           → api/lps/documents (DELETE); admin-only, destructive

import type { AgentToolMeta } from '@/lib/accounting/agent-tools-manifest'

const RELATIONS = { domain: 'lp' as const, accessDomain: 'lp_relations' as const, accessFeature: 'lp_portal' as const }

export const LP_RELATIONS_TOOL_MANIFEST: AgentToolMeta[] = [
  {
    name: 'lp_messages',
    description:
      "The LP inbox: messages LPs sent from their portal's Contact form, newest first, each with its status (open or " +
      'resolved), the investor and the replies sent, plus the announcements the fund sent. Only investors in your entities.',
    scope: 'read',
    ...RELATIONS,
    inputSchema: {
      type: 'object',
      properties: { status: { type: 'string', enum: ['open', 'resolved'], description: 'Only threads in this state.' } },
      additionalProperties: false,
    },
  },
  {
    name: 'lp_message_reply',
    description:
      "Reply to an LP's message: emails the LP (their authorized users Cc'd), records the reply in their portal and marks " +
      'the thread resolved. Show the person the reply first; from a chat it waits for their approval. Needs an outbound ' +
      'email provider.',
    scope: 'write',
    ...RELATIONS,
    inputSchema: {
      type: 'object',
      required: ['message_id', 'body'],
      properties: {
        message_id: { type: 'string', description: "The LP's message (lp_messages id), not a reply." },
        body: { type: 'string', description: 'The reply, as plain text.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'lp_message_status',
    description: "Mark an LP's message thread open or resolved, without replying.",
    scope: 'write',
    ...RELATIONS,
    inputSchema: {
      type: 'object',
      required: ['message_id', 'status'],
      properties: {
        message_id: { type: 'string' },
        status: { type: 'string', enum: ['open', 'resolved'] },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'lp_onboarding',
    description:
      "LP onboarding, as the Onboarding page shows it: the fund's required document kinds, and every entity against them " +
      "with each item's status (outstanding, submitted, verified, rejected, waived, expired), its documents and note, the " +
      "entity's profile and whether its investor has a portal account to upload with. Only entities in your scope.",
    scope: 'read',
    ...RELATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        lp: { type: 'string', description: 'Only this LP entity or investor (name or id).' },
        outstanding_only: { type: 'boolean', description: 'Only entities with something still outstanding.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'lp_onboarding_review',
    description:
      'Review one onboarding item for an LP entity: verified, rejected (with a note the LP sees; they are emailed), waived, ' +
      'or back to outstanding. Verifying wire_instructions needs the callback (who you spoke to, the number you called, ' +
      "the date). Verifying a tax_form can record the partner's tax form in the same step with `tax`, when you have " +
      'tax-reporting write. From a chat it waits for approval.',
    scope: 'write',
    ...RELATIONS,
    inputSchema: {
      type: 'object',
      required: ['lp', 'kind', 'status'],
      properties: {
        lp: { type: 'string', description: 'The LP entity (name or id).' },
        kind: { type: 'string', description: 'The item kind, from lp_onboarding (e.g. subscription_agreement, tax_form, kyc, wire_instructions).' },
        status: { type: 'string', enum: ['verified', 'rejected', 'waived', 'outstanding'] },
        note: { type: 'string', description: 'Required to reject; the LP sees it.' },
        expires_on: { type: 'string', description: 'YYYY-MM-DD, for an item that expires (e.g. a KYC check).' },
        document_id: { type: 'string', description: 'An LP document of this fund to attach to the item (lp_documents).' },
        callback: {
          type: 'object',
          description: 'For verifying wire_instructions: { contact, phone, spoke_on (YYYY-MM-DD) }.',
          properties: { contact: { type: 'string' }, phone: { type: 'string' }, spoke_on: { type: 'string' } },
        },
        tax: { type: 'object', description: "For verifying a tax_form: the form's facts (form_type, legal_name, tin_type, signed_date, …), as the Onboarding page sends them." },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'lp_onboarding_set_kinds',
    description:
      "Set which documents the fund requires from every LP for onboarding (the list replaces the current one). Kinds are " +
      'listed by lp_onboarding (allKinds). From a chat it waits for approval.',
    scope: 'write',
    ...RELATIONS,
    inputSchema: {
      type: 'object',
      required: ['kinds'],
      properties: { kinds: { type: 'array', items: { type: 'string' } } },
      additionalProperties: false,
    },
  },
  {
    name: 'lp_onboarding_request',
    description:
      'Email LPs for the onboarding items they still owe: one email per LP account (authorized users Cc\'d), or the ' +
      "investor's contact email when they have no account, listing each entity's outstanding and sent-back items with a " +
      'link to upload in the portal. Call with preview: true first and show the person the recipients and items (that runs ' +
      'at once and sends nothing); the send itself waits for approval from a chat. Needs the LP portal on.',
    scope: 'write',
    ...RELATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        lps: { type: 'array', items: { type: 'string' }, description: 'LP entities (names or ids). Default: every entity with something outstanding.' },
        message: { type: 'string', description: 'Your own opening paragraph, instead of the standard one.' },
        preview: { type: 'boolean', description: 'Return the recipients and items without sending.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'lp_live_report_sharing',
    description: "Which investors see the fund's live LP report (their report card) in their portal. Admin only, as on the LP Portal page.",
    scope: 'read',
    ...RELATIONS,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'lp_share_live_report',
    description:
      "Set which investors see the fund's live LP report in their portal. The list replaces the current one; an empty list " +
      'unpublishes it. Investors are names or ids. Admin only, as on the LP Portal page; from a chat it waits for approval.',
    scope: 'write',
    ...RELATIONS,
    inputSchema: {
      type: 'object',
      required: ['investors'],
      properties: { investors: { type: 'array', items: { type: 'string' } } },
      additionalProperties: false,
    },
  },
  {
    name: 'lp_live_report_settings',
    description: "The live LP report cards' header (description) and footer, as the LPs page's report settings show them.",
    scope: 'read',
    domain: 'lp',
    accessDomain: 'lp_capital',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'set_lp_live_report_settings',
    description:
      "Change the live LP report cards' header (description) and/or footer. A field left out is kept; an empty string " +
      'clears it. From a chat it waits for approval.',
    scope: 'write',
    domain: 'lp',
    accessDomain: 'lp_capital',
    inputSchema: {
      type: 'object',
      properties: { description: { type: 'string' }, footer: { type: 'string' } },
      additionalProperties: false,
    },
  },
  {
    name: 'lp_documents',
    description:
      "The fund's LP portal documents, newest first: title, file, category, date, scope (every LP, named investors, or a " +
      "vehicle's investors) and who each is shared with. Only documents your entities' investors can see.",
    scope: 'read',
    ...RELATIONS,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'lp_delete_document',
    description:
      "DESTRUCTIVE. Delete an LP portal document: its record, who it was shared with and the stored file, so LPs no longer " +
      'see it. Staged until an admin approves it. It cannot be undone; upload the file again to restore it.',
    scope: 'write',
    destructive: true,
    ...RELATIONS,
    inputSchema: {
      type: 'object',
      required: ['document_id'],
      properties: { document_id: { type: 'string', description: 'From lp_documents.' } },
      additionalProperties: false,
    },
  },
]
