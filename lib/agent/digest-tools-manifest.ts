// Pure metadata for the weekly digest (lib/digest/weekly.ts). NO server imports. Handlers live in
// digest-tools.ts. The preference is the caller's own, so set_weekly_digest applies directly.

import type { AgentToolMeta } from '@/lib/accounting/agent-tools-manifest'

export const DIGEST_TOOL_MANIFEST: AgentToolMeta[] = [
  {
    name: 'weekly_digest',
    description:
      'The weekly portfolio digest for the person asking: whether they get it by email on Mondays, and what this week\'s ' +
      'would hold across the companies they can see (new company updates with headline figures, largest KPI moves, unusual ' +
      'values waiting in Review, team notes, company news), as of now.',
    scope: 'read',
    domain: 'portfolio',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'set_weekly_digest',
    description: 'Turn the Monday weekly digest email on or off for the person asking (their own preference only).',
    scope: 'write',
    domain: 'portfolio',
    inputSchema: {
      type: 'object',
      properties: { enabled: { type: 'boolean' } },
      required: ['enabled'],
      additionalProperties: false,
    },
  },
]
