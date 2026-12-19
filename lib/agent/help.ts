// The MCP `help` tool's content: what this connection can do, by topic, for the member asking.
//
// show_home is the visual welcome. `help` is the text answer behind it, for a host that cannot draw
// the home dashboard and for the questions the home page does not answer: "how do I save a view?",
// "what charts can you make?", "what are the common views?", "why did my change not happen?".
//
// Pure: no server imports. The handler (dashboard-tools.ts) gathers the member's own lists (saved
// dashboards and views, the starters their access allows) and passes them in, so every answer is
// already limited to what they may open. Wording stays generic: no fund's names or figures here.

import { areasFor, DASHBOARD_TIPS, type CanRead } from './getting-started'
import type { StarterView } from '@/lib/custom-views/starters'
import { CHART_TYPES } from '@/lib/custom-views/spec'
import { AREA_TOPICS, HELP_TOPICS, type HelpTopic } from './help-topics'
import type { ConnectionAnswer } from './connection'

export { HELP_TOPICS, type HelpTopic } from './help-topics'

const TOPIC_BLURB: Record<HelpTopic, string> = {
  overview: 'what this connection can do, in one page',
  access: 'who you are signed in as, and what this connection may read and change',
  views: 'custom views: open, build, change, share and export them',
  starters: 'commonly used views, ready to open and save',
  dashboards: 'the built-in dashboards and saved dashboards',
  charts: 'charting figures, and the chart types a view can use',
  exports: 'PDFs and Excel files',
  approvals: 'why a change can wait for approval, and how to approve it',
  digests: 'daily and weekly digests by email, Slack or on request, and approving from Slack',
  checklists: 'checklists for a close, calls, distributions, statements and letters, and who signs them off',
  wallets: 'wallet accounts and their token ledgers, token mapping, asset groups and composition',
  funds: 'working in more than one fund',
  portfolio: 'companies, positions, marks, KPIs and documents',
  books: 'statements, the ledger, the bank and fund performance',
  lps: 'commitments, calls, distributions and investor reporting',
  forecast: 'budgets, forecasts and variance',
  deals: 'inbound deal flow',
  diligence: 'deals in diligence, memos and checklists',
}

export interface HelpInput {
  topic?: unknown
  fundName?: string | null
  canRead?: CanRead
  /** The built-in dashboards this member may open, by label. */
  dashboards: string[]
  /** Their saved and shared dashboards, by name. */
  savedDashboards: string[]
  /** Their saved and shared custom views, by name. */
  savedViews: string[]
  /** The starter views their access allows. */
  starters: StarterView[]
  /** How many funds this connection can work in, when known. */
  fundCount?: number | null
  /** Who is asking and what the credential may do (lib/agent/connection.ts); for overview and access. */
  connection?: ConnectionAnswer | null
}

export interface HelpResult {
  topic: HelpTopic
  /** The answer, for the assistant to put in its own words. */
  text: string
  /** Other topics to offer, with what each covers. */
  more_topics: { topic: HelpTopic; about: string }[]
  saved_views?: string[]
  saved_dashboards?: string[]
  /** Starters as { key, name, description }; with topic "starters", each also carries its spec. */
  starters?: ({ key: string; name: string; description: string; spec?: Record<string, unknown> })[]
  /** With topic "access" (and on the overview): the connection itself, as data. */
  connection?: ConnectionAnswer
  /** For the assistant, not the user: which tools do what for this topic. */
  for_assistant: string
}

/** The topic asked for, or overview. A near miss ("view", "custom views", "LP") still lands. */
export function helpTopic(raw: unknown): HelpTopic {
  const t = String(raw ?? '').trim().toLowerCase().replace(/[^a-z ]/g, '')
  if (!t) return 'overview'
  if ((HELP_TOPICS as readonly string[]).includes(t)) return t as HelpTopic
  const alias: [RegExp, HelpTopic][] = [
    [/checklist|sign ?off|maker|checker/, 'checklists'],
    [/wallet|token|crypto|chain|onchain|zerion|bitcoin|composition|gemini|cutover/, 'wallets'],
    [/who am i|whoami|signed in|logged in|access|permission|my role|credential|api key|refus|denied/, 'access'],
    [/starter|template|common|example|gallery/, 'starters'],
    [/view/, 'views'],
    [/dashboard|home/, 'dashboards'],
    [/chart|graph|plot/, 'charts'],
    [/pdf|excel|export|download|file|report card/, 'exports'],
    [/digest|slack|summary|what did i miss|catch me up|notif/, 'digests'],
    [/approv|stag|pending/, 'approvals'],
    [/fund/, 'funds'],
    [/lp|investor|capital|call|distribution/, 'lps'],
    [/book|ledger|statement|bank|account|journal/, 'books'],
    [/forecast|budget|variance/, 'forecast'],
    [/deal|pitch|inbound/, 'deals'],
    [/diligence|memo/, 'diligence'],
    [/portfolio|compan|kpi|position|mark/, 'portfolio'],
  ]
  return alias.find(([re]) => re.test(t))?.[1] ?? 'overview'
}

/** Per area, the tools worth naming to the assistant; the rest it finds with search_tools. */
const AREA_TOOLS: Partial<Record<HelpTopic, string>> = {
  portfolio: 'portfolio_summary and query_portfolio (whose positions carry each holding\'s last mark date, source and age) answer ' +
    'what is held and its value; mark_status says which holdings have current marks and which are stale; valuation_support says what stands behind each mark at a period end (figures, round documents, flags, the quarter\'s method and a valued holding\'s memo) and valuation_support_pack hands it over as a PDF plus files; valuation_methods and set_valuation_method hold a company at its last round or value it for a quarter, and a valued one is valued with the portfolio-company-valuation skill (valuation_skill, valuation_brief, save_valuation, then propose_valuation_mark, which stages the mark for approval); fund_register reads a fund ' +
    'holding\'s terms, notices and NAV statements with the mark each booked; list_company_documents and read_company_document find ' +
    'and read a holding\'s files and update attachments. company_metrics lists a company\'s KPIs; add_company_metric, ' +
    'update_company_metric and delete_company_metric change which KPIs it tracks, and record_metric_value records a value. ' +
    'company_notes reads the team\'s notes on a company; add_company_note adds one, edit_company_note and ' +
    'delete_company_note change or remove one. company_summary reads its stored AI summary; clear_company_summary wipes it. mailbox_status says whether the person\'s own mailbox is connected for ' +
    'mailbox reading (off by default), and mailbox_check reads it now. review_queue given an email\'s id lists that inbound email\'s reviews; ' +
    'resolve_email_reviews approves or dismisses all of them at once. Other read tools: search_tools finds them by keyword.',
  books: 'firm_overview shows every entity\'s books at a glance (closed through, drafts, open bank rows, tie-out); ' +
    'firm_bank lists the open bank rows across them; entity_family gives an entity group\'s intercompany balances. ' +
    'entity_status lists what needs attention on one entity, each issue with a link to the page that fixes it; firm_drafts ' +
    'lists the drafts waiting to post across every entity the person can see (post them with post_drafts per entity); ' +
    'close_status says where each entity stands for a quarter-end; preview_close shows what a close would allocate and what ' +
    'blocks it; create_suggested_drafts with dryRun lists the entries the Close page suggests for the open months, and with ' +
    'their ids makes them as drafts; period_entries reads back what a closed period allocated. financial_statements, query_ledger and list_bank_transactions read the books; ' +
    'unpost_bank_transaction and ignore_bank_transaction (with a reason) handle a posted bank row; entity_call_settings and ' +
    'set_entity_call_settings read and set an entity\'s wire instructions and call-notice period; financial_statements_workbook ' +
    'hands over the statement workpapers as an .xlsx link. Other read ' +
    'tools: search_tools finds them by keyword.',
  deals: 'deals_list_inbound and deals_inbound_detail read deal flow (a deal\'s detail carries its owner, latest screen, and its ' +
    'pitch and attachments as text). Every new deal is screened with the fund\'s own screening skill if it has one: ' +
    'deals_screen_status reads the screen, deals_screen runs it again on the app\'s worker, and to run it yourself (a fund with no ' +
    'server key, or the user asks) read the skill with deals_screening_skill and save the result with deals_save_screen. ' +
    'Intake webhooks (URLs other tools post deals to) are deals_intake_sources and deals_intake_source_save (admins). ' +
    'When the fund records screens in Affinity, each screen proposes a note and field values: deals_affinity_writes lists them and ' +
    'deals_affinity_write_decide approves (posts) or rejects one; deals_affinity_settings and deals_affinity_settings_save are the settings (admins). ' +
    'deals_research_inbound queues web research; deals_promote_to_diligence opens a deal room. Other read tools: search_tools finds them by keyword.',
}

/** One sentence: who is signed in, how, and whether they may change anything. */
function signedInLine(c: ConnectionAnswer): string {
  const who = c.member.email ? `${c.member.email} (${c.member.role})` : `a ${c.member.role}`
  const may = c.credential.canChange === null ? '' : c.credential.canChange ? ', allowed to read and change' : ', read only'
  return `Signed in to ${c.fund ?? 'the fund'} as ${who}, through ${c.credential.kind === 'unknown' ? 'this connection' : `a ${c.credential.kind}`}${may}.`
}

const list = (items: string[], none: string) => (items.length ? items.join(', ') : none)
const bullet = (items: string[]) => items.map(i => `- ${i}`)

export function buildHelp(input: HelpInput): HelpResult {
  const topic = helpTopic(input.topic)
  const areas = areasFor(input.canRead)
  const areaKeys = new Set(areas.map(a => a.key))
  const lines: string[] = []
  let forAssistant = ''
  const result: Partial<HelpResult> = {}
  const starterList = (starters: StarterView[]) => starters.map(s => ({ key: s.key, name: s.name, description: s.description }))

  switch (topic) {
    case 'overview': {
      lines.push(`Connected to ${input.fundName ?? 'the fund'}'s Portfolio app, as this member. Everything is limited to what their own access allows.`)
      if (input.connection) lines.push(signedInLine(input.connection))
      lines.push('', 'What they can ask about:')
      lines.push(...bullet(areas.map(a => `${a.label}: ${a.blurb} For example, "${a.questions[0]}"`)))
      lines.push('', `Dashboards they can open: ${list(input.dashboards, 'none for this access')}.`)
      if (input.savedDashboards.length) lines.push(`Their saved dashboards: ${input.savedDashboards.join(', ')}.`)
      lines.push(`Their custom views: ${list(input.savedViews, 'none saved yet')}.`)
      if (input.starters.length) lines.push(`Starter views to begin from: ${input.starters.map(s => s.name).join(', ')}.`)
      lines.push('', 'Tips:', ...bullet(DASHBOARD_TIPS))
      lines.push('', 'Ask for help on a topic for more: access, views, starters, charts, exports, approvals, digests, checklists, wallets, or any area above.')
      result.saved_views = input.savedViews
      if (input.connection) result.connection = input.connection
      result.saved_dashboards = input.savedDashboards
      result.starters = starterList(input.starters)
      forAssistant = 'Give a short, friendly overview with three suggestions to try first; do not list tool names. ' +
        'Call show_home instead when the host can draw it. Call help again with a topic for a how-to question.'
      break
    }
    case 'access': {
      const c = input.connection
      if (!c) {
        lines.push('The connection could not be described just now. Everything is still limited to what this member\'s own access allows.')
        forAssistant = 'Try help with topic access again; if a call was refused, its error says why.'
        break
      }
      lines.push(signedInLine(c))
      lines.push(`Deployment: ${c.deployment.origin ?? 'this deployment'}, version ${c.deployment.version}.`)
      lines.push('', 'Access by area:', ...bullet(c.access.map(a => `${a.area}: ${a.level}`)))
      if (c.noAccess.length) lines.push(`No access: ${c.noAccess.join(', ')}.`)
      lines.push(`Entities they can see: ${c.entities === 'all' ? 'all of the fund\'s entities' : list(c.entities, 'none')}.`)
      lines.push('', c.credential.note)
      if (c.member.admin) lines.push('As an admin, they can approve changes that wait for approval.')
      else lines.push('An admin of the fund can widen their access in Settings.')
      result.connection = c
      forAssistant = 'Answer in plain words. When a call was refused, say which area or permission it needs from this list. ' +
        'To work in another fund, list_funds and use_fund. For what to ask or open next, help with no topic.'
      break
    }
    case 'views': {
      lines.push('Custom views are layouts of tiles, charts, tables and notes over live fund data. A view saves the layout, never the figures: each time it opens, every block loads again as the person viewing it, so two members can open the same view and each sees only what their own access allows.')
      lines.push('', `Their views: ${list(input.savedViews, 'none saved yet')}.`)
      if (input.starters.length) lines.push(`Starter views: ${input.starters.map(s => s.name).join(', ')}.`)
      lines.push('', 'What they can do:')
      lines.push(...bullet([
        'Open a view by name: "open my Monday portfolio view". Filters such as vehicle and as-of date can be changed when opening it.',
        'Build a new one by describing it: "NAV, unfunded and the ten largest positions, filterable by vehicle". It is shown live before anything is saved.',
        'Start from a starter view and change it in words, then save it under their own name.',
        'Change a saved view: "add unfunded commitments as a tile to my LP view".',
        'Share a view with the fund, export it as a PDF or Excel workbook, or delete it.',
        'Every saved view is also under Views in the app, and the app\'s New view page offers the same starters.',
      ]))
      result.saved_views = input.savedViews
      result.starters = starterList(input.starters)
      forAssistant = 'list_custom_views lists them; open_custom_view opens one; preview_custom_view shows a new or changed spec live; ' +
        'save_custom_view saves (only when asked); get_custom_view_spec reads a spec to change it; export_custom_view makes a PDF or xlsx link; ' +
        'delete_custom_view removes one (only when asked). For a starter, call help with topic "starters" to get its spec, then preview_custom_view.'
      break
    }
    case 'starters': {
      lines.push('Starter views are commonly used layouts, ready to open on live data. Open one as it is, or change it in words and save it under a new name.')
      if (input.starters.length) {
        lines.push('', ...bullet(input.starters.map(s => `${s.name}: ${s.description}`)))
      } else {
        lines.push('', 'None of the starters fit this member\'s access.')
      }
      result.starters = input.starters.map(s => ({ key: s.key, name: s.name, description: s.description, spec: s.spec }))
      forAssistant = 'To open a starter, pass its spec to preview_custom_view as it is (add arguments for vehicle or as_of if the user names one). ' +
        'To keep it, call save_custom_view with the spec and the name the user wants, only once they ask. Change the spec freely first; ' +
        'preview_custom_view says what is wrong if an edit breaks it.'
      break
    }
    case 'dashboards': {
      lines.push(`Built-in dashboards they can open: ${list(input.dashboards, 'none for this access')}.`)
      lines.push(`Their saved dashboards: ${list(input.savedDashboards, 'none saved yet')}.`)
      lines.push('', ...bullet([
        'Open one by asking for it: "show the portfolio dashboard", "statements for the main fund, last quarter".',
        'Say "save this as Q3 LP review" to keep a dashboard with its settings; it reopens on current figures in any later conversation.',
        'Inside a dashboard, click a company or change the period, then ask about what is on screen.',
        'For a layout of their own choosing, build a custom view instead (help topic "views").',
      ]))
      result.saved_dashboards = input.savedDashboards
      forAssistant = 'show_home, show_portfolio_dashboard, show_company_dashboard, show_financial_statements, show_lp_dashboard and show_capital_calls draw them; ' +
        'list_dashboards, open_dashboard, save_dashboard and delete_dashboard manage saved ones.'
      break
    }
    case 'charts': {
      lines.push('Two ways to get a chart:')
      lines.push(...bullet([
        'A quick chart of figures already in the conversation: "chart fair value by company", "plot NAV by quarter". Bars compare categories; a line follows one measure over time.',
        `A chart in a custom view, which stays live and can be saved. Views can use these chart types: ${CHART_TYPES.join(', ')}, plus KPI tiles with sparklines and period comparisons, gauges, tables with totals and colour, pivots and heatmaps.`,
      ]))
      lines.push('', 'Commonly used charts:')
      lines.push(...bullet([
        'Largest positions by fair value (bar)',
        'Share of fair value by stage or industry (pie)',
        'NAV by investor (bar)',
        'DPI and TVPI by vehicle (columns)',
        'Income and expenses by quarter (columns)',
        'Cash at month end (line)',
        'A reported KPI by company and period (heatmap)',
        'Deals by status, or diligence deals by stage (bar or funnel)',
      ]))
      if (input.starters.length) lines.push('', `Each of these is in a starter view: ${input.starters.map(s => s.name).join(', ')}.`)
      result.starters = starterList(input.starters)
      forAssistant = 'show_chart draws figures you already fetched (never invent them). For a live chart, write a custom view spec and call preview_custom_view; ' +
        'the starters (help topic "starters") are worked examples of every common chart.'
      break
    }
    case 'exports': {
      lines.push('Files they can ask for, each as a download link that works for a short time and only for them:')
      lines.push(...bullet([
        'A custom view as a PDF or an Excel workbook.',
        ...(areaKeys.has('books') ? ['Financial statements and fund performance as PDFs, the statement workpapers and a forecast as workbooks.'] : []),
        ...(areaKeys.has('lps') ? ['An investor\'s capital account statement or report card as a PDF, and report cards for many investors at once.'] : []),
        ...(areaKeys.has('diligence') ? ['A diligence memo as a document.'] : []),
      ]))
      forAssistant = 'export_custom_view, financial_statements_pdf, financial_statements_workbook, fund_performance_pdf, forecast_workbook, lp_statement_pdf, lp_report_card_pdf, ' +
        'lp_report_cards_zip, diligence_memo_export. Use search_tools if one is not in your list. Links expire: call the tool again rather than re-sharing an old link.'
      break
    }
    case 'approvals': {
      lines.push('Some changes made from a conversation wait for approval instead of applying at once. When that happens nothing has changed yet: the change is staged, and the person approves it in the conversation or in the app.')
      lines.push(...bullet([
        'Each staged change is shown in plain words first; it applies only after an explicit yes.',
        'A fix made of several changes is staged as one run, so it is approved once.',
        'Some changes can only be approved in the app, by an admin; the link to it comes back with the change.',
        'Changes still waiting are listed on the pending changes page in the app, where they can be approved or withdrawn.',
      ]))
      forAssistant = 'list_pending_actions lists them; approve_action applies one only after the user says yes; reject_action declines; ' +
        'stage_run groups several changes. Never approve on your own judgement.'
      break
    }
    case 'digests': {
      lines.push('Each person can have a daily digest, a weekly digest, both or neither, and picks what goes in each and how it reaches them: by email, as a Slack direct message, or both. Either one can also be asked for at any time in the conversation.')
      lines.push(...bullet([
        'Events to choose from: changes waiting for their approval, new company updates, largest KPI moves, unusual values in Review, team notes, company news, the quarter close, administrator statement review and deadlines. Only the ones their access covers are offered, cut to the entities they can see.',
        'The daily digest looks back a day; the weekly one a week, on the weekday they choose (Monday by default). A digest with nothing in it is not sent.',
        'Slack needs the fund\'s Slack app, which an admin sets up in Settings. People are found in Slack by the email on their account.',
        'When an admin turns on approving from Slack, each waiting change in a Slack digest has Approve and Reject buttons, under the same rules as the app: members decide only what they staged, admin-only changes need an admin, and publishing to LPs is still approved in the app.',
        'In the app, all of this is under Settings → Digests (and Settings → Slack for admins).',
      ]))
      forAssistant = 'digest returns the daily or weekly digest now (or since a date); digest_settings reads their settings and the events they may pick; ' +
        'set_digest_settings changes them; send_digest_now sends one to them now; link_slack links or unlinks their Slack. Admins: slack_settings reads the ' +
        'Slack app, set_slack_settings turns Slack approvals on or off. The Slack token and signing secret never go through a chat.'
      break
    }
    case 'checklists': {
      lines.push('A checklist is the fund\'s own list of controls for a recurring job: a period close, a capital call, a distribution, a quarter\'s LP statements or an LP letter. The fund writes a template once; each item says what has to be true, what proves it and how to complete it, so a person and an assistant work it the same way.')
      lines.push(...bullet([
        'Start a template on a record, or set it to start on every new call or distribution. It keeps the template version it began with.',
        'Items the app can confirm itself (the period is closed, the review is signed off, the call is posted) are ticked by automatic checks.',
        'An assistant can tick an item when it attaches what it checked, or when the item\'s automatic check passes. Not applicable and flagged need a reason.',
        'A reviewer approves or declines with a comment. Whoever worked items cannot approve while someone else in the fund could. Open items warn; an item marked required blocks approval.',
        'Every tick, note and review is kept with who did it and through which door: the app, an assistant or the API.',
        'In the app, a checklist sits on its record: a call or distribution on the vehicle\'s capital accounts, a close on the periods page, a quarter\'s statements on the statement review, a letter in its editor. Templates are under Settings.',
      ]))
      forAssistant = 'checklists with status outstanding answers "what is left"; checklists given one id reads it; checklist_update_item works an item ' +
        'with evidence; checklist_run_checks re-runs the automatic checks; checklist_templates and checklist_template_save read and edit the templates; ' +
        'checklist_start starts one on a record. checklist_review is the person\'s decision: call it only when they say so.'
      break
    }
    case 'wallets': {
      lines.push('A wallet account is an on-chain address or an exchange account held by one entity, kept like a bank account: every movement of every token in or out, read from the chain, an exchange or a CSV. Classified movements post to the books as holding transactions.')
      lines.push(...bullet([
        'Add a wallet with its entity, chain and address (a public, watch-only address; never a key). EVM and Solana history comes from Zerion, which needs an API key an admin saves on the Wallets page; Bitcoin needs none; a Gemini account reads through a read-only (Auditor) API key an admin saves; any other exchange is filled from a CSV export.',
        'Sync reads the history. A long one is read over several syncs, each carrying on where the last stopped. With daily sync on, new movements arrive every day.',
        'Each movement is classified (buy, sell, swap, between own wallets, transfer, income, fee, other). Likely spam, such as a look-alike address or worthless dust from a stranger, is set aside as ignored and can be restored.',
        'Each token maps to the holding it is reported under, and to one of the fund\'s asset groups. Several tokens can share one holding. A locked or LP position can be carried at its total value only.',
        'Posting: review what each on-chain transaction would write, pick, and post. A buy is a purchase paid in cash, a sell an exit with its basis from the fund\'s lot method, a swap an exit and a purchase settled in kind, income is income in kind, a payment in tokens for a holding is an investment paid in tokens, and gas is capitalised into what was acquired or written off. Unposting takes a whole transaction back off the books.',
        'Prices: each token holding gets a price feed (DefiLlama, with CoinGecko as the fallback) priced at the end of each day in UTC. Prices are stored on the fund\'s schedule (only on demand, daily, weekly on a chosen day, or each month, quarter or year end), and any date can be fetched on demand.',
        'Each pricing day also books its entries: the wallets\' classified movements up to that day become holding transactions, then each token holding of each entity past its cutover gets its mark at that day\'s price. By default the journal entries are staged as drafts to review and post from the journal; an admin can have them posted straight away, or keep prices only. Book entries for a date does the same for any date. A newer staged mark replaces an earlier draft mark from the same month, so one mark per holding waits; month-end marks stay for the close. Movements still to classify or map are counted and left for later.',
        'Marks: a mark is what moves a token holding\'s value on the books, as an unrealized gain or loss. Book marks for a date reviews every token holding of every entity past its cutover by hand and books the ones picked. The close stops until a quoted holding\'s period-end mark is booked, and warns when wallet movements in the period are not posted or the books\' units differ from the wallets\'.',
        'Cutover: an entity that carried its tokens as one lump holding moves to one holding per token on a date. The lump\'s cost is transferred to each token holding: cash-equivalent holdings (stablecoins) at face, the rest by value; each is marked to its value that day, and the movements on or before the date are covered by that opening position.',
        'A wallet\'s statement shows a period like a bank statement: each token\'s opening units, ins, outs and closing units, with what the chain reports beside them. The close also warns when a wallet\'s units differ from the chain at its last reading in the period, and when a held token has no price at period end.',
        'Composition values the ledger\'s units at the daily price (or the wallet\'s own last reading where there is none), by token, asset group, holding, custodian (on chain or which exchange), wallet or chain, and can compare with an earlier date. The token_positions dataset of query_portfolio carries the same figures into custom views and charts; the starter view "Token composition" is a ready-made one.',
        'The schedule of investments lists digital assets under their asset groups with subtotals. An asset group marked cash equivalent (stablecoins) shows on the balance sheet as cash equivalents, and an admin can show digital assets as their own balance sheet line. Both are presentation only.',
        'Proof of control: record how the fund showed it controls a wallet (a signed message, a test transaction or a custodian statement). Until then the wallet is an assertion, not evidence.',
        'In the app, all of this is on the Wallets page under Portfolio (Statement and Composition tabs; the Books tab holds prices and the cutover).',
      ]))
      forAssistant = 'crypto_wallets lists wallets; crypto_wallet_save adds or changes one; crypto_wallet_sync reads its history; crypto_wallet_import_csv imports a CSV; ' +
        'crypto_wallet_ledger reads the ledger and crypto_wallet_classify classifies, values or ignores rows; crypto_tokens and crypto_token_update map tokens to holdings and groups; ' +
        'crypto_asset_groups and crypto_asset_group_save manage groups (and mark one as cash equivalents); crypto_stablecoin_allocations and crypto_stablecoin_allocation_save record stablecoins held for something other than own use, which the balance sheet shows as their own line; crypto_composition reports composition, by custodian too, against an earlier date; crypto_wallet_statement gives a wallet\'s period; ' +
        'crypto_wallet_verify records proof of control; crypto_wallet_settings (admins) saves the history key, the digital assets balance sheet line, the price schedule and what each pricing day books; query_portfolio has the token positions dataset for views and show_chart. ' +
        'crypto_wallet_post_preview then crypto_wallet_post post rows to the books, crypto_wallet_unpost takes them back; crypto_token_prices sets up price feeds and fetches a date; crypto_token_marks_preview then crypto_token_marks_book book marks for a date; crypto_stage_entries books a date\'s movements and marks as drafts (post them with post_drafts) or posted; ' +
        'crypto_cutover_preview then crypto_cutover move an entity from a lump holding (crypto_cutover_undo, admins, undoes it); crypto_wallet_credentials (admins) saves a Gemini key.'
      break
    }
    case 'funds': {
      const n = input.fundCount ?? null
      lines.push(n && n > 1
        ? `This connection can work in ${n} funds, one at a time. Every answer says which fund it came from, and changes only go to the active fund.`
        : 'A connection can work in one fund or, for some admins, several funds one at a time. Every answer says which fund it came from, and changes only go to the active fund.')
      lines.push(...bullet([
        'Ask "which funds can you see?" or "switch to the other fund" on a connection with more than one.',
        'Switching here does not move any other conversation.',
      ]))
      forAssistant = 'list_funds lists them and use_fund switches, where the connection serves more than one fund. Confirm the fund with the user before any change when more than one could be meant.'
      break
    }
    default: {
      const area = areas.find(a => a.key === topic)
      if (!area) {
        lines.push('This member\'s access does not include that area. Ask an admin of the fund if they need it.')
        forAssistant = 'Do not describe what that area holds.'
        break
      }
      const starters = input.starters.filter(s => s.area === topic)
      lines.push(`${area.label}: ${area.blurb}`, '', 'Questions to try:', ...bullet(area.questions.map(q => `"${q}"`)))
      if (starters.length) lines.push('', `Starter views: ${starters.map(s => `${s.name} (${s.description})`).join('; ')}`)
      result.starters = starterList(starters)
      forAssistant = AREA_TOOLS[topic] ?? 'Answer with the area\'s read tools; search_tools finds them by keyword.'
    }
  }

  return {
    topic,
    text: lines.join('\n'),
    more_topics: HELP_TOPICS
      .filter(t => t !== topic && (!AREA_TOPICS.includes(t) || areaKeys.has(t)))
      .map(t => ({ topic: t, about: TOPIC_BLURB[t] })),
    ...result,
    for_assistant: forAssistant,
  }
}
