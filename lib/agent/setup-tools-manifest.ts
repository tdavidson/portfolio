import type { AgentToolMeta } from '@/lib/accounting/agent-tools-manifest'
import { VEHICLE_KINDS } from '@/lib/vehicle-kinds'
import { STEP_KEYS } from '@/lib/onboarding/progress'
import { DEFAULT_FEATURE_VISIBILITY } from '@/lib/types/features'

// Setting a fund up without the web app: where setup stands, and one call that applies a plan
// (lib/onboarding/setup-plan.ts). Admins only: both are gated on the `admin` domain, which no
// grant confers. Fund-scoped (`domain: 'portfolio'` is the dispatch grouping, not the gate).

const ENTITY = {
  type: 'object',
  properties: {
    name: { type: 'string', description: 'e.g. "Fund I", "Acme SPV", "Hemrock Management".' },
    kind: { type: 'string', enum: [...VEHICLE_KINDS], description: 'Default fund. manco turns management company books (the management_company product) on for admins if they are off.' },
    vintageYear: { type: 'integer' },
  },
  required: ['name'],
  additionalProperties: false,
}

const TEAM_MEMBER = {
  type: 'object',
  properties: {
    email: { type: 'string' },
    role: { type: 'string', enum: ['admin', 'member'], description: 'Default member. Admins approve deletes, capital calls, distributions, LP publishing and K-1 finalization.' },
    preset: {
      type: 'string',
      enum: ['cfo', 'fund_admin', 'tax', 'auditor', 'investment_team', 'investor_relations'],
      description: 'Members only. Sets their access to every area in one step.',
    },
    accessEndsOn: { type: 'string', description: 'YYYY-MM-DD. Members only, e.g. an auditor or tax preparer for one engagement.' },
    entities: {
      description: '"all" (default) or a list of entity names they may see.',
      oneOf: [{ type: 'string', enum: ['all'] }, { type: 'array', items: { type: 'string' } }],
    },
  },
  required: ['email'],
  additionalProperties: false,
}

export const SETUP_TOOL_MANIFEST: AgentToolMeta[] = [
  {
    name: 'setup_status',
    description:
      'Where this fund\'s setup stands, for an admin: the products that are on, its entities, the team and their access, ' +
      'how AI runs here (a server key, or the person\'s own assistant with no key, and what works each way), ' +
      'and the getting-started checklist with each step\'s status (and whether the fund skipped it). Each open step says which tool does it from chat ' +
      '(often setup_fund, add_partner, record_investment, post_ledger_text or close_period) or links the web page where it lives. ' +
      'Call this first when someone asks to set up the fund, and again after each change.',
    scope: 'read',
    domain: 'portfolio',
    accessDomain: 'admin',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'setup_fund',
    description:
      'Set the fund up from a plan, in one call: its name, the products it runs, its entities (each gets a chart of accounts), ' +
      'its team with their access, and the email addresses allowed to send company updates; it also skips or unskips getting-started steps, ' +
      'and sets whether a feature is open to members or admins only (featureAccess, e.g. make the Inbound page admins only). Safe to re-run: entities match by name, ' +
      'people and senders by email. Adding someone who has no account sends them an invitation email. ' +
      'Products: portfolio_reporting, fund_operations (books, carry, tax, compliance), lp_reporting (LP capital and portal), ' +
      'investment_workflow (deals and diligence), management_company. While the fund is new this is the full choice; once it is ' +
      'set up, products are only added, never switched off. Presets: cfo, fund_admin, tax, auditor, investment_team, investor_relations. ' +
      'Confirm the plan with the person before calling. Do not ask for or pass API keys or passwords here.',
    scope: 'write',
    domain: 'portfolio',
    accessDomain: 'admin',
    inputSchema: {
      type: 'object',
      properties: {
        fundName: { type: 'string' },
        products: {
          type: 'array',
          items: { type: 'string', enum: ['portfolio_reporting', 'fund_operations', 'lp_reporting', 'investment_workflow', 'management_company'] },
        },
        entities: { type: 'array', items: ENTITY },
        team: { type: 'array', items: TEAM_MEMBER },
        authorizedSenders: {
          type: 'array',
          description: 'People or addresses allowed to email company updates in.',
          items: { type: 'object', properties: { email: { type: 'string' }, label: { type: 'string' } }, required: ['email'], additionalProperties: false },
        },
        aiMode: {
          type: 'string',
          enum: ['assistant'],
          description: 'Record that this fund runs AI through the person\'s own assistant, with no server key. setup_status lists what works that way and what needs a key.',
        },
        finish: { type: 'boolean', description: 'Mark setup as finished, so the web app stops showing the setup wizard.' },
        unusualValueChecks: {
          type: 'boolean',
          description: 'Flag unusual values (on by default): an extracted KPI far from the company\'s previous period (a units slip, a change of sign, ' +
            'three times higher or lower, a percentage moving 50 points) is saved and also sent to Review. setup_status shows the current setting.',
        },
        companyNewsEnabled: { type: 'boolean', description: 'Turn company news on or off: a weekly web lookup per company that has a website, using the fund\'s AI provider (Anthropic, for web search). Off by default. Confirm with the person first; it spends AI tokens.' },
        skipSteps: {
          type: 'array',
          items: { type: 'string', enum: [...STEP_KEYS] },
          description: 'Getting started checklist steps (setup_status checklist.steps[].step) to skip for the whole fund. ' +
            'A skipped step stops counting against "done"; once every step is done or skipped, Getting started leaves the web app\'s sidebar. ' +
            'Confirm with the person first.',
        },
        unskipSteps: {
          type: 'array',
          items: { type: 'string', enum: [...STEP_KEYS] },
          description: 'Checklist steps to put back after a skip.',
        },
        featureAccess: {
          type: 'object',
          description: 'Who may open a feature that is on: "everyone" (members, subject to their access grants) or "admin" (admins only). ' +
            'For example { "inbound": "admin" } keeps the Inbound page, the mailbox API and the inbox tools to admins. ' +
            'A feature that is off stays off; turn its product on first. setup_status lists each feature\'s current setting under featureAccess. ' +
            'Confirm with the person first.',
          properties: Object.fromEntries(Object.keys(DEFAULT_FEATURE_VISIBILITY).map(k => [k, { type: 'string', enum: ['everyone', 'admin'] }])),
          additionalProperties: false,
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'environment_status',
    description:
      "Which of the fund's credentials are set, and where: saved in Settings, set in the deployment's environment (a .env file " +
      'or the host\'s environment variables), or missing. Lists the variable name for each (ANTHROPIC_API_KEY, POSTMARK_SERVER_TOKEN, ' +
      'GOOGLE_CLIENT_SECRET and the rest), the non-secret connection settings update_fund_connections changes, and whether a Gmail ' +
      'or Outlook mailbox is connected for sending (an admin connects one by signing in at the connectUrl; it cannot be done from chat). Never returns a ' +
      'value. When the person needs a key, tell them which variable to add to their .env (or host settings) and to redeploy; never ' +
      'ask them to paste a key into the chat.',
    scope: 'read',
    domain: 'portfolio',
    accessDomain: 'admin',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'update_fund_connections',
    description:
      'Choose the AI provider and model, the outbound and inbound email providers, and their non-secret details (sender name and ' +
      'address, Postmark inbound address, Resend inbound domain, Google client id, Microsoft client id and tenant, Outlook send-as mailbox). Keys and secrets are refused here: they go in the ' +
      'deployment\'s environment (environment_status lists the variable names) or in Settings. ' +
      'An empty string clears a field. The same checks as the Settings page. There is no default model: AI features stop until the ' +
      'provider in use has a model chosen, so set the model with the provider (setup_status ai.model says what is chosen and flags a ' +
      'retired or retiring model, and ai.model.choices lists the key\'s newest models to offer the person).',
    scope: 'write',
    domain: 'portfolio',
    accessDomain: 'admin',
    inputSchema: {
      type: 'object',
      properties: {
        defaultAIProvider: { type: 'string', enum: ['anthropic', 'openai', 'openrouter'] },
        claudeModel: { type: 'string', description: 'A model id from Anthropic\'s current model list. Required before Claude runs.' },
        openaiModel: { type: 'string', description: 'A model id from OpenAI\'s current model list. Required before OpenAI runs.' },
        openrouterModel: { type: 'string', description: 'An OpenRouter model id. Required before OpenRouter runs.' },
        openrouterBaseUrl: { type: 'string', description: 'Default https://openrouter.ai/api/v1' },
        outboundEmailProvider: { type: 'string', description: 'resend, postmark, gmail or outlook; "" for none. Sends system email (invites, approvals, LP notices). gmail and outlook send from the mailbox an admin connected in Settings (environment_status mailboxes says whether one is).' },
        asksEmailProvider: { type: 'string', description: 'resend, postmark, gmail or outlook; "" for none. Sends the quarterly data requests and the follow-ups to companies.' },
        systemEmailFromName: { type: 'string' },
        systemEmailFromAddress: { type: 'string' },
        inboundEmailProvider: { type: 'string', description: 'postmark or resend; "" for none. Receives forwarded company updates and other inbound mail.' },
        postmarkInboundAddress: { type: 'string', description: 'The address Postmark gives the fund\'s inbound server.' },
        resendInboundDomain: { type: 'string', description: 'The domain with receiving turned on in Resend; mail to any address on it comes to the fund.' },
        googleClientId: { type: 'string', description: 'Google OAuth client id for Drive. The secret goes in GOOGLE_CLIENT_SECRET.' },
        microsoftClientId: { type: 'string', description: 'Microsoft Entra app (client) id for sending through Outlook. The secret goes in MICROSOFT_CLIENT_SECRET or Settings.' },
        microsoftTenantId: { type: 'string', description: 'The Microsoft tenant to sign in to: a tenant id or domain. Default organizations (any work or school account).' },
        outlookSendAs: { type: 'string', description: 'Optional: send Outlook email as this mailbox (a shared mailbox the connected account has Send As rights on). "" to send as the account itself.' },
      },
      additionalProperties: false,
    },
  },
]
