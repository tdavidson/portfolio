// Pure metadata for company news (lib/companies/news.ts). NO server imports. Handlers live in
// news-tools.ts. Read scope, gated like the company page (the portfolio domain); only companies
// within the member's entities.

import type { AgentToolMeta } from '@/lib/accounting/agent-tools-manifest'

export const NEWS_TOOL_MANIFEST: AgentToolMeta[] = [
  {
    name: 'company_news',
    description:
      'News found on the web about portfolio companies (funding, product, customers, partnership, leadership, hiring, ' +
      'recognition, risk), each with its source address, publisher and date. With company, that company\'s items; without, ' +
      'every company you can see, plus highlights: one item per company, most important first. Only when the fund has ' +
      'company news on (setup_status shows companyNewsEnabled; setup_fund turns it on). Dismissed items are left out.',
    scope: 'read',
    domain: 'portfolio',
    inputSchema: {
      type: 'object',
      properties: {
        company: { type: 'string', description: 'One company: its id or name. Default: all you can see.' },
        days: { type: 'integer', minimum: 1, maximum: 365, description: 'How far back, in days. Default 7 for all companies, 90 for one.' },
        topic: { type: 'string', enum: ['funding', 'product', 'customers', 'partnership', 'leadership', 'hiring', 'recognition', 'risk', 'other'] },
        limit: { type: 'integer', minimum: 1, maximum: 200 },
      },
      additionalProperties: false,
    },
  },
]
