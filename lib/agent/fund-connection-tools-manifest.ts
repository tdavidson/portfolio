import type { AgentToolMeta } from '@/lib/accounting/agent-tools-manifest'

// Pure metadata for the FUND CONNECTION pair tools: which of this fund's investors are the same LP
// as an investor of a connected fund, so the report cards show that LP's positions in both. NO
// server imports. Handlers live in fund-connection-tools.ts and call lib/fund-connections, as the
// Settings → Fund connections routes do.
//
//   fund_connection_pairs         → api/settings/fund-connections/[id]/pairs (GET)
//   pair_connected_investors      → api/settings/fund-connections/[id]/pairs (POST)
//   unpair_connected_investors    → api/settings/fund-connections/[id]/pairs (DELETE)
//
// Admins only, like the routes: the `admin` domain, which no grant confers. Asking another fund to
// connect, and accepting, stay in Settings: they name another fund's admin by email.

const CONNECTION = {
  type: 'string',
  description: 'The connected fund, by name, or the connection id. Optional when this fund has one active connection.',
}

export const FUND_CONNECTION_TOOL_MANIFEST: AgentToolMeta[] = [
  {
    name: 'fund_connection_pairs',
    description:
      "This fund's connections to other funds, and on each active one: the investor pairs (ours and theirs, and who has approved), " +
      'the pairs the app suggests (same name or contact email), and our investors not yet paired. A pair puts the LP\'s positions in ' +
      'the other fund on their report card here once both funds\' admins approve it. Admin only.',
    scope: 'read',
    domain: 'portfolio',
    accessDomain: 'admin',
    inputSchema: {
      type: 'object',
      properties: { connection: CONNECTION },
      additionalProperties: false,
    },
  },
  {
    name: 'pair_connected_investors',
    description:
      "Pair our investors with the same LP in a connected fund, or approve pairs the other fund proposed. Each pair counts once both " +
      "funds' admins approve it; proposing approves it for this fund. `ours` is our investor (name, alternate name or id). `theirs` is " +
      "their investor: an id from fund_connection_pairs, or their exact name; leave it out to approve a pair they already proposed. " +
      'Each investor can be in one pair per connection; group investors under a parent (lp_update_investor) to put several on one card. ' +
      'Admin only. Staged for approval from the assistant.',
    scope: 'write',
    domain: 'portfolio',
    accessDomain: 'admin',
    inputSchema: {
      type: 'object',
      required: ['pairs'],
      properties: {
        connection: CONNECTION,
        pairs: {
          type: 'array',
          minItems: 1,
          maxItems: 200,
          items: {
            type: 'object',
            required: ['ours'],
            properties: {
              ours: { type: 'string', description: 'Our investor, by name, alternate name or id.' },
              theirs: { type: 'string', description: "Their investor: an id from fund_connection_pairs, or their exact name." },
            },
            additionalProperties: false,
          },
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'unpair_connected_investors',
    description:
      "Remove the pair for one of our investors on a connection, whoever proposed it: their positions in the other fund leave the " +
      'report card at once. Admin only. Staged for approval from the assistant.',
    scope: 'write',
    domain: 'portfolio',
    accessDomain: 'admin',
    inputSchema: {
      type: 'object',
      required: ['investor'],
      properties: {
        connection: CONNECTION,
        investor: { type: 'string', description: 'Our investor in the pair, by name, alternate name or id.' },
      },
      additionalProperties: false,
    },
  },
]
