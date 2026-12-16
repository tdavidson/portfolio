import type { Metadata } from 'next'
import { Github, Scale, ExternalLink, BookOpen, Home, LayoutGrid, Archive, Newspaper, ListChecks, Globe, Building2, ClipboardCheck, Mail, Upload, Send, Settings, MessageSquare, Monitor, PanelLeftClose, Sparkles, Shield, ShieldCheck, Handshake, Users, ArrowDownCircle, DollarSign, FileText, Briefcase, Crown, Lightbulb, Microscope } from 'lucide-react'
import { AnalystToggleButton } from '@/components/analyst-button'
import { AnalystPanel } from '@/components/analyst-panel'
import { PRIVACY_URL, PRODUCT_DOCS, PRODUCT_SITE, TERMS_URL } from '@/lib/site-links'
import { AREAS } from '@/lib/agent/getting-started'

export const metadata: Metadata = { title: 'Support' }

export default function SupportPage() {
  const tocLinks = (
    <ul className="space-y-1 text-muted-foreground">
      <li><a href="#links" className="hover:text-foreground underline underline-offset-4">Links</a></li>
      <li><a href="#getting-started" className="hover:text-foreground underline underline-offset-4">Getting started</a></li>
      <li className="pl-4"><a href="#start" className="hover:text-foreground underline underline-offset-4">Start</a></li>
      <li className="pl-4"><a href="#setup-checklist" className="hover:text-foreground underline underline-offset-4">Setup checklist</a></li>
      <li className="pl-4"><a href="#signing-in" className="hover:text-foreground underline underline-offset-4">Signing in</a></li>
      <li className="pl-4"><a href="#setup" className="hover:text-foreground underline underline-offset-4">Self-hosting &amp; license</a></li>
      <li><a href="#portfolio" className="hover:text-foreground underline underline-offset-4">Portfolio</a></li>
      <li className="pl-4"><a href="#company-detail" className="hover:text-foreground underline underline-offset-4">Company detail</a></li>
      <li><a href="#views" className="hover:text-foreground underline underline-offset-4">Views</a></li>
      <li><a href="#review" className="hover:text-foreground underline underline-offset-4">Review</a></li>
      <li className="pl-4"><a href="#approving-changes" className="hover:text-foreground underline underline-offset-4">Approvals</a></li>
      <li><a href="#inbound" className="hover:text-foreground underline underline-offset-4">Inbound</a></li>
      <li className="pl-4"><a href="#email-detail" className="hover:text-foreground underline underline-offset-4">Email detail</a></li>
      <li className="pl-4"><a href="#company-updates" className="hover:text-foreground underline underline-offset-4">Company updates</a></li>
      <li><a href="#import" className="hover:text-foreground underline underline-offset-4">Import</a></li>
      <li><a href="#asks" className="hover:text-foreground underline underline-offset-4">Asks</a></li>
      <li><a href="#settings" className="hover:text-foreground underline underline-offset-4">Settings</a></li>
      <li className="pl-4"><a href="#access" className="hover:text-foreground underline underline-offset-4">Access</a></li>
      <li className="pl-4"><a href="#digests" className="hover:text-foreground underline underline-offset-4">Digests &amp; Slack</a></li>
      <li><a href="#notes" className="hover:text-foreground underline underline-offset-4">Notes</a></li>
      <li><a href="#interactions" className="hover:text-foreground underline underline-offset-4">Interactions</a></li>
      <li><a href="#deals" className="hover:text-foreground underline underline-offset-4">Deals</a></li>
      <li><a href="#diligence" className="hover:text-foreground underline underline-offset-4">Diligence</a></li>
      <li><a href="#investments" className="hover:text-foreground underline underline-offset-4">Investments</a></li>
      <li className="pl-4"><a href="#valuation-support" className="hover:text-foreground underline underline-offset-4">Valuation support</a></li>
      <li className="pl-4"><a href="#wallets" className="hover:text-foreground underline underline-offset-4">Wallets</a></li>
      <li><a href="#funds" className="hover:text-foreground underline underline-offset-4">Financials</a></li>
      <li className="pl-4"><a href="#accounting" className="hover:text-foreground underline underline-offset-4">Accounting</a></li>
      <li><a href="#forecast" className="hover:text-foreground underline underline-offset-4">Forecast</a></li>
      <li><a href="#management-company" className="hover:text-foreground underline underline-offset-4">Management company</a></li>
      <li><a href="#checklists" className="hover:text-foreground underline underline-offset-4">Checklists</a></li>
      <li><a href="#letters" className="hover:text-foreground underline underline-offset-4">Letters</a></li>
      <li><a href="#lps" className="hover:text-foreground underline underline-offset-4">LPs</a></li>
      <li className="pl-4"><a href="#lp-portal" className="hover:text-foreground underline underline-offset-4">LP portal</a></li>
      <li><a href="#compliance" className="hover:text-foreground underline underline-offset-4">Compliance</a></li>
      <li><a href="#usage" className="hover:text-foreground underline underline-offset-4">Usage</a></li>
      <li><a href="#audit" className="hover:text-foreground underline underline-offset-4">Audit</a></li>
      <li><a href="#analyst" className="hover:text-foreground underline underline-offset-4">Analyst</a></li>
      <li><a href="#ai-assistants" className="hover:text-foreground underline underline-offset-4">Claude &amp; ChatGPT</a></li>
      <li><a href="#file-handling" className="hover:text-foreground underline underline-offset-4">File Handling &amp; Security</a></li>
      <li><a href="#updates" className="hover:text-foreground underline underline-offset-4">Version updates</a></li>
      <li><a href="#sidebar" className="hover:text-foreground underline underline-offset-4">Navigation &amp; theme</a></li>
    </ul>
  )

  return (
    <div className="p-4 md:p-8">
      <div className="flex items-center justify-between mb-6">
        <h1 className="text-2xl font-semibold tracking-tight">Support</h1>
        <AnalystToggleButton />
      </div>

      <div className="flex flex-col lg:flex-row gap-6 items-start">
      <div className="flex-1 min-w-0 w-full">
      <div className="flex gap-16">
        {/* Main content */}
        <div className="flex-1 min-w-0 max-w-3xl space-y-8 text-sm leading-relaxed">
          {/* Contact info */}
          <div className="rounded-card border bg-card p-5">
            <h2 className="text-base font-medium mb-2">Need help?</h2>
            <p className="text-muted-foreground">
              For questions about your fund&apos;s data, companies, metrics, or account access,
              contact the admin on your team. For technical questions, feature requests, or bug reports,
              reach out to Taylor Davidson at{' '}
              <a
                href="https://www.hemrock.com"
                target="_blank"
                rel="noopener noreferrer"
                className="text-foreground underline underline-offset-4 hover:text-foreground/80"
              >
                Hemrock
              </a>
              {' '}or open an issue on{' '}
              <a
                href="https://github.com/tdavidson/portfolio"
                target="_blank"
                rel="noopener noreferrer"
                className="text-foreground underline underline-offset-4 hover:text-foreground/80"
              >
                GitHub
              </a>
              .
            </p>
          </div>

          {/* The links the in-app footer used to carry on every page. It no longer appears on
              /start, so this is where they are guaranteed to be found. */}
          <div id="links" className="rounded-card border bg-card p-5">
            <h2 className="text-base font-medium mb-3">Links</h2>
            <ul className="flex flex-wrap gap-x-6 gap-y-2 text-muted-foreground">
              <li>
                <a href="https://hemrock.com" target="_blank" rel="noopener noreferrer" className="flex items-center gap-1.5 hover:text-foreground transition-colors">
                  <ExternalLink className="h-3.5 w-3.5" />Hemrock
                </a>
              </li>
              <li>
                <a href="https://github.com/tdavidson/portfolio" target="_blank" rel="noopener noreferrer" className="flex items-center gap-1.5 hover:text-foreground transition-colors">
                  <Github className="h-3.5 w-3.5" />GitHub
                </a>
              </li>
              <li>
                <a href="https://github.com/tdavidson/portfolio/blob/main/LICENSE.md" target="_blank" rel="noopener noreferrer" className="flex items-center gap-1.5 hover:text-foreground transition-colors">
                  <Scale className="h-3.5 w-3.5" />License
                </a>
              </li>
              <li>
                <a href={PRODUCT_SITE} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1.5 hover:text-foreground transition-colors">
                  <ExternalLink className="h-3.5 w-3.5" />Product
                </a>
              </li>
              <li>
                <a href={PRODUCT_DOCS} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1.5 hover:text-foreground transition-colors">
                  <BookOpen className="h-3.5 w-3.5" />Docs
                </a>
              </li>
              {TERMS_URL && (
                <li>
                  <a href={TERMS_URL} target="_blank" rel="noopener noreferrer" className="hover:text-foreground transition-colors">Terms</a>
                </li>
              )}
              {PRIVACY_URL && (
                <li>
                  <a href={PRIVACY_URL} target="_blank" rel="noopener noreferrer" className="hover:text-foreground transition-colors">Privacy</a>
                </li>
              )}
            </ul>
          </div>

          {/* Table of contents, inline on mobile only */}
          <nav className="xl:hidden">
            <h2 className="text-base font-medium mb-2">On this page</h2>
            {tocLinks}
          </nav>

          {/* Sections */}
        <div id="getting-started">
          <h2 className="text-base font-medium mb-2">Getting started</h2>
          <p className="text-muted-foreground mb-2">
            This platform is designed to automate the collection, parsing, and tracking of portfolio
            company reports. Instead of manually copying numbers out of emails and spreadsheets,
            the system uses AI to extract metrics from whatever format your companies send &mdash;
            emails, PDFs, Excel workbooks, slide decks, images &mdash; and writes the data directly
            into each company&apos;s metrics history.
          </p>
          <p className="text-muted-foreground mb-2">
            The fastest way to get data flowing is to forward reporting emails to the <strong>inbound address</strong> shown
            in Settings. You can forward emails yourself, or give the inbound address to your
            founders or fund analysts and ask them to CC or send reports directly. Every email that
            arrives at that address is automatically parsed: the system identifies which company it&apos;s
            from, extracts the metrics you&apos;ve defined, and flags anything it&apos;s unsure about
            for your review.
          </p>
          <p className="text-muted-foreground mb-2">
            Not everything arrives by email. Files you download &mdash; PDFs, Excel workbooks, Word docs,
            PowerPoint decks, CSVs and images &mdash; can be added to a company&rsquo;s documents through the
            <strong>Import</strong> page, and spreadsheets of metrics or investment history can be pasted there in
            bulk.
          </p>
          <p className="text-muted-foreground mb-2">
            Once data starts flowing, the <strong>Portfolio</strong> dashboard shows every company, the
            <strong> Review</strong> queue catches anything that needs a human decision, and the <strong>Analyst</strong> is
            available on every page. The goal is to spend less time on data entry and more time on the analysis
            and conversations that matter.
          </p>
          <p className="text-muted-foreground">
            The app is four products an admin turns on separately in Settings &mdash; <strong>Portfolio
            Reporting</strong>, <strong>Investment workflow</strong> (deals and diligence), <strong>LP Reporting</strong> and
            <strong> Fund operations</strong> (accounting, forecast, compliance) &mdash; so you only see what your fund
            uses. On a phone you can install it as an app from the browser&rsquo;s Share or Install menu.
          </p>
        </div>

        <div id="start" className="pl-4 border-l-2 border-border">
          <h3 className="text-base font-medium mb-2 flex items-center gap-2">
            <Home className="h-3.5 w-3.5 text-muted-foreground" />
            Start
          </h3>
          <p className="text-muted-foreground">
            Members land on <strong>Start</strong>: an Analyst chat across everything you can see, with quick actions for the common tasks &mdash; add a company, an investment or a vehicle, import documents, add a deal, issue a capital call, or declare a distribution. Ask a question or pick a task. Each entity&rsquo;s <strong>Admin</strong> page carries the same actions for that entity, with a <strong>Capital calls</strong> card showing each open call&rsquo;s received, outstanding and overdue, how many partners have paid, and who says they wired.
          </p>
        </div>

        <div id="setup-checklist" className="pl-4 border-l-2 border-border">
          <h3 className="text-base font-medium mb-2 flex items-center gap-2">
            <ListChecks className="h-3.5 w-3.5 text-muted-foreground" />
            Setup checklist
          </h3>
          <p className="text-muted-foreground">
            Admins get a <strong>Getting started</strong> checklist in the sidebar: the steps that set a fund up, filtered to the products you use. A step that doesn&rsquo;t apply can be <strong>skipped</strong>, and a skip is saved for the whole fund, so every admin sees the same list. Once every step is done or skipped, Getting started leaves the sidebar; the <strong>Getting started</strong> button on Settings brings it back. A connected assistant can skip or restore steps too, with <code className="font-mono text-xs">setup_fund</code>, and <code className="font-mono text-xs">setup_status</code> reports which are skipped.
          </p>
        </div>

        <div id="signing-in" className="pl-4 border-l-2 border-border">
          <h3 className="text-base font-medium mb-2 flex items-center gap-2">
            <Shield className="h-3.5 w-3.5 text-muted-foreground" />
            Signing in
          </h3>
          <p className="text-muted-foreground">
            Sign in with your password or with a <strong>6-digit code</strong> sent to your email. A code works once and <strong>expires after 10 minutes</strong>; ask for a new one if it runs out. The email states the code up front, so Gmail and most phones offer to copy it for you. Password resets and email changes use codes the same way, and two-factor authentication (Settings) adds an authenticator code on top.
          </p>
        </div>

        <div id="setup" className="pl-4 border-l-2 border-border">
          <h3 className="text-base font-medium mb-2">Self-hosting &amp; license</h3>
          <p className="text-muted-foreground mb-2">
            Under the hood, the platform uses a database, authentication, file storage, inbound email
            processing, and an AI provider, with prebuilt integrations for several third-party services
            across the stack. Download it from{' '}
            <a
              href="https://github.com/tdavidson/portfolio"
              target="_blank"
              rel="noopener noreferrer"
              className="text-foreground underline underline-offset-4 hover:text-foreground/80"
            >
              GitHub
            </a>
            {' '}and deploy it on your own accounts; DOCS.md in the repository is the full installation guide
            &mdash; database, environment variables, encryption, email providers, AI and deployment. You control
            the operational details and the costs. Most services in the stack have generous free tiers; AI
            features need an API key from Anthropic, OpenAI or OpenRouter, which are paid accounts.
          </p>
          <p className="text-muted-foreground mb-2">
            <strong>Background jobs</strong> run from one scheduled job a day, which fits Vercel&rsquo;s free plan, and
            only for features your fund uses and that have work waiting. Queued work such as OCR, deal research and the
            memo agent starts the moment it is queued. A deployment needs the <code className="font-mono text-xs">CRON_SECRET</code> environment
            variable for this; DOCS.md, under Background jobs, has the details and an optional faster schedule for paid plans.
          </p>
          <p id="license" className="text-muted-foreground mb-2">
            <strong>License:</strong> Apache License 2.0. You are free to use it, modify it, and deploy it on
            your own infrastructure &mdash; for your own fund or commercially. There are no per-seat fees and no
            single-fund restriction. It includes an express patent grant, and the software is provided as-is,
            without warranty of any kind. Per its trademark clause, it does not grant rights to the
            &ldquo;Hemrock&rdquo; or &ldquo;Unstructured Ventures&rdquo; names or logos &mdash; if you fork or
            redeploy the software, please use your own branding. Read the{' '}
            <a
              href="https://github.com/tdavidson/portfolio/blob/main/LICENSE.md"
              target="_blank"
              rel="noopener noreferrer"
              className="text-foreground underline underline-offset-4 hover:text-foreground/80"
            >
              full license
            </a>
            .
          </p>
          <p className="text-muted-foreground">
            <a
              href="https://www.hemrock.com"
              target="_blank"
              rel="noopener noreferrer"
              className="text-foreground underline underline-offset-4 hover:text-foreground/80"
            >
              Taylor Davidson
            </a>
            {' '}of Hemrock offers paid setup and support on your own infrastructure and accounts, including
            onboarding your portfolio data &mdash; write to{' '}
            <a href="mailto:hello@hemrock.com" className="text-foreground underline underline-offset-4 hover:text-foreground/80">
              hello@hemrock.com
            </a>
            .
          </p>
        </div>

        <div id="portfolio">
          <h2 className="text-base font-medium mb-2 flex items-center gap-2">
            <Building2 className="h-4 w-4 text-muted-foreground" />
            Portfolio
          </h2>
          <p className="text-muted-foreground mb-2">
            The Portfolio page is the main dashboard for monitoring the fund. Companies show as <strong>cards or a table</strong> with their headline metrics (such as MRR and cash balance), filtered by status (Active by default), sorted by name or investment date, and searchable from the box above the grid. <strong>Fund holdings</strong> (your positions in other funds) are cards in the same grid, showing NAV and TVPI with the commitment, the share called and the NAV date; in the table view they are listed in their own table. Digital assets are listed below.
          </p>
          <p className="text-muted-foreground mb-2">
            An <strong>entity picker</strong> narrows the dashboard to one fund or SPV; your choice is saved to your account, and an admin sets the default under Settings &rarr; Portfolio Reporting &rarr; Dashboard entities. Settings &rarr; <strong>Default metrics</strong> applies a metric set to every company.
          </p>
          <p className="text-muted-foreground mb-2">
            Click any company to open its detail page. Anyone with write access to the portfolio can edit company details, metrics and aliases (alternative names that help the system match inbound emails to the right company).
          </p>
          <p className="text-muted-foreground mb-2">
            With <strong>Company news</strong> turned on (Settings &rarr; Portfolio, off by default), a <strong>This week</strong> panel
            lists the week&rsquo;s news, one line per company, most important first. The fund&rsquo;s AI looks each company up on the
            web at most once a week, keeps only dated items with a source, and stays under a monthly token cap the admin sets. A
            company is followed when it has a website and is not marked &ldquo;Leave out of company news&rdquo;.
          </p>
          <p className="text-muted-foreground">
            The header&rsquo;s notes and chat buttons open the fund-level notes and the Analyst. Each note belongs to an entity, and is read by the people who can see that entity.
          </p>
        </div>

        <div id="company-detail" className="pl-4 border-l-2 border-border">
          <h3 className="text-base font-medium mb-2 flex items-center gap-2">
            <Building2 className="h-3.5 w-3.5 text-muted-foreground" />
            Company Detail
          </h3>
          <p className="text-muted-foreground mb-2">
            Clicking a company on the Portfolio dashboard opens its detail page. At the top you&apos;ll
            see the company name, headline metrics (like MRR and cash balance), and badges for stage,
            industry and portfolio groups &mdash; or <strong>Fund holding</strong> / <strong>Digital asset</strong>. Anyone
            with write access can edit the name, aliases, stage, industry, founders, overview, and other details
            that give the AI more context for analysis. The same page holds fund holdings (with the underlying
            fund&rsquo;s register: commitment, NAV and capital calls) and digital assets (with wallets and units),
            and companies and assets show a <strong>price feed</strong> with any marks owed; it shows only the panels
            that kind of holding uses.
          </p>
          <p className="text-muted-foreground mb-2">
            The main content area starts with the <strong>Analyst</strong> card. This is where you
            can generate an AI-powered summary of the company based on all available data &mdash; reported
            metrics, email content, uploaded documents, and any previous summaries. The AI acts as a
            senior analyst preparing a portfolio review memo: it highlights current performance, trends,
            strengths, risks, and follow-up questions. You can regenerate the summary at any time as new
            data comes in, clear it to start fresh, or upload additional context documents (board decks,
            strategy memos, investor updates) directly from this card to give the AI more to work with.
            If your fund has multiple AI providers configured, a provider selector lets you choose
            which AI to use for each generation.
          </p>
          <p className="text-muted-foreground mb-2">
            Below the Analyst is the <strong>metrics section</strong>, where each metric has its own
            chart card. You can add new metrics directly from this page using the &ldquo;Add metric&rdquo;
            button, or delete a metric and all its data from its card. Each chart shows data points over
            time, color-coded by confidence level (green for high, amber for medium, red for low) with
            manual entries shown as hollow circles. Click any data point on a chart to open a popover
            where you can view the full details &mdash; period, value, confidence, source email, and
            notes &mdash; and edit or delete the value directly. You can also add data points manually
            using the &ldquo;Add&rdquo; button on each card, which is useful for entering historical data
            or correcting values. An export button at the top lets you download all metric data as a CSV.
            An <strong>Updates</strong> panel lists each update the company reported, with its period, attachments,
            an inline preview, and the OCR status of scanned pages.
          </p>
          <p className="text-muted-foreground mb-2">
            Further down the page, a <strong>documents section</strong> lists all files associated with
            the company &mdash; both files you&apos;ve uploaded and attachments from processed emails.
            These documents are available to the Analyst when generating summaries. Individual file
            uploads are limited to 20 MB per file. Finally, if the company has additional details like founders,
            contact emails, an overview, investment thesis, or a current business update, those appear
            at the bottom. A <strong>notes panel</strong> on
            the right side (or toggled via the chat button on mobile) lets your team leave company-specific
            observations. Each note belongs to an entity: on a company two funds share, Fund I&rsquo;s notes are
            read only by people who can see Fund I.
          </p>
          <p className="text-muted-foreground mb-2">
            <strong>Contacts</strong> are people, each with a name, email, title, whether they are the primary contact and whether
            they get metric requests; edit them one by one or paste a list. Inbound matching and asks use their emails. With company
            news on, a <strong>News</strong> section lists the company&rsquo;s recent items with their sources; an admin can dismiss an
            item for everyone.
          </p>
          <p className="text-muted-foreground">
            The company page also has an <strong>Investments</strong> section with the fund&rsquo;s transactions in
            that company &mdash; see <a href="#investments" className="text-foreground underline underline-offset-4 hover:text-foreground/80">Investments</a>.
          </p>
        </div>

        <div id="views">
          <h2 className="text-base font-medium mb-2 flex items-center gap-2">
            <LayoutGrid className="h-4 w-4 text-muted-foreground" />
            Views
          </h2>
          <p className="text-muted-foreground mb-2">
            <strong>Views</strong> are screens you design yourself on live portfolio, fund and LP data. Open Views in the sidebar,
            choose <strong>New view</strong> and describe what you want &mdash; &ldquo;NAV, unfunded and the largest positions,
            filterable by vehicle&rdquo; &mdash; and the fund&rsquo;s AI builds it and shows a live preview. Change it in words
            (&ldquo;make the positions a table&rdquo;), name it, choose whether to share it with the fund, and save. You can also ask
            Claude or ChatGPT for a view over the connector; it previews the view in the chat and saves it to the same list. A fund
            with no AI key builds views that way.
          </p>
          <p className="text-muted-foreground mb-2">
            Or start from a <strong>starter view</strong> on the New view page: portfolio overview, positions below cost, company KPIs
            by period, LP capital, capital calls outstanding, fund performance, income, expenses and cash, deal flow, and the diligence
            pipeline. You see only the starters whose data you can read, and opening or saving one needs no AI key.
          </p>
          <p className="text-muted-foreground mb-2">
            A view is built from a fixed set of blocks: <strong>KPI tiles</strong> (with a change against the prior month, quarter or
            year, a sparkline, or a figure worked out from other tiles), <strong>charts</strong> (bar, stacked and grouped bar, column,
            line, area, pie and donut, scatter, combo, waterfall, funnel, heatmap and gauge, with one or several measures),
            <strong> tables</strong> (totals and subtotals, calculated columns, colour by sign or scale, and a click through to the
            company), <strong>pivot tables</strong> and text. Pick lists and from/to ranges at the top filter the whole page. The data
            comes from the portfolio, LPs and their capital accounts, deals, diligence, the ledger, and fund performance, monthly
            P&amp;L and cash and the forecast.
          </p>
          <p className="text-muted-foreground">
            A view stores the recipe, never the figures, so it always opens on current numbers, and every block loads with the access
            of the person opening it: a block they can&rsquo;t read shows as unavailable, and a shared view never carries its
            author&rsquo;s access. <strong>Change</strong> reopens a saved view in the builder (a colleague&rsquo;s shared view opens as
            your own copy). <strong>PDF</strong> and <strong>Excel</strong> export the view with its numbers and formats; from a chat,
            ask for the export and you get a download link.
          </p>
        </div>

        <div id="review">
          <h2 className="text-base font-medium mb-2 flex items-center gap-2">
            <ClipboardCheck className="h-4 w-4 text-muted-foreground" />
            Review
          </h2>
          <p className="text-muted-foreground mb-2">
            When inbound emails are processed, the AI pipeline sometimes flags items that need a human
            decision. These flagged items appear in the Review queue. Common reasons include: a <strong>new
            company</strong> was detected that doesn&apos;t match any existing portfolio company, a metric
            value was extracted with <strong>low confidence</strong>, a reporting period was ambiguous or duplicated, the
            company couldn&apos;t be identified, or a metric couldn&apos;t be found in the report at all. Review also
            holds emails that match a deal in diligence (<strong>Diligence match</strong>, accepted into its data room
            by a person), and NAV, capital-call and distribution notices from funds you hold &mdash; each fund notice
            is approved into the right entity.
          </p>
          <p className="text-muted-foreground mb-2">
            <strong>Unusual value</strong> flags a KPI read from an email that is far from the company&rsquo;s previous period for
            the same metric: a likely units slip (about a thousand times, or a thousandth), a change of sign, three times higher or
            lower, or a percentage moving 50 points. The value is saved as usual, and the review shows the earlier value beside it;
            rejecting it removes the value, unless someone has edited it since. It is on by default (Settings &rarr; Portfolio &rarr;
            Review checks), and values typed in by a person are never checked.
          </p>
          <p className="text-muted-foreground mb-2">
            Each review item shows you the issue type, the extracted value (if any), and a snippet of
            context from the source email so you can make an informed decision. You can accept the
            extracted value as-is, reject it, or manually correct it with the right number. For new
            company detections, you can create the company or map it to an existing one.
          </p>
          <p className="text-muted-foreground mb-2">
            The <strong>review badge</strong> in the sidebar shows how many items are waiting for attention. Once all
            review items for a given email are resolved, that email&apos;s status automatically moves
            from &ldquo;needs review&rdquo; to &ldquo;success.&rdquo; You can also dismiss all review
            items for an email at once if the entire report should be skipped.
          </p>
          <p className="text-muted-foreground">
            Staying on top of the review queue is important &mdash; it&apos;s how you ensure the
            data flowing into your portfolio metrics is accurate. The system is designed to err on the
            side of flagging rather than silently writing bad data.
          </p>
        </div>

        <div id="approving-changes" className="pl-4 border-l-2 border-border">
          <h3 className="text-base font-medium mb-2 flex items-center gap-2">
            <ListChecks className="h-3.5 w-3.5 text-muted-foreground" />
            Approvals
          </h3>
          <p className="text-muted-foreground mb-2">
            Changes the Analyst, a connected Claude or ChatGPT, or a script drafts rather than makes &mdash; metric updates, investments, journal entries, capital calls &mdash; wait for a person. The <strong>Approvals</strong> page lists them. A member sees only the changes they staged themselves, and the page appears in their sidebar only while one of theirs is waiting; admins see every change waiting, including members&rsquo; proposals that need an admin. Changes from the Analyst can also be approved or rejected in the <a href="#analyst" className="underline underline-offset-4 hover:text-foreground">Analyst</a> panel, and a change a chat staged can be approved by saying yes in that chat.
          </p>
          <p className="text-muted-foreground">
            A fix that needs several changes can be staged as one <strong>run</strong>: you review the steps and the balances they should leave, approve once, and the run can be undone. Admin-only changes wait for an admin; the person who proposed one can withdraw it.
          </p>
        </div>

        <div id="inbound">
          <h2 className="text-base font-medium mb-2 flex items-center gap-2">
            <Mail className="h-4 w-4 text-muted-foreground" />
            Inbound
          </h2>
          <p className="text-muted-foreground mb-2">
            Inbound shows every email that has been received and processed by the system. It&apos;s the
            audit trail for all automated report ingestion. Each row displays the sender, subject line,
            which company the email was matched to, and the <strong>processing status</strong> (success, needs review,
            failed, processing, pending, or skipped). Every email is first classified as reporting, an interaction,
            a deal, diligence, or other, and the detail page shows where it was routed.
          </p>
          <p className="text-muted-foreground mb-2">
            Filter by status, company and date range (from the last 7 days to last year). Filters
            apply immediately as you change them. The list is paginated and sorted by most recent first,
            so new emails always appear at the top.
          </p>
          <p className="text-muted-foreground mb-2">
            Clicking on any email opens its detail view. There you&apos;ll see the full processing
            result: which company was identified, which metrics were extracted and their values, the
            reporting period that was detected, and any review items that were created. The raw email
            body and attachment information are also available for reference.
          </p>
          <p className="text-muted-foreground mb-2">
            If an email failed processing (for example, the AI key was misconfigured or the email
            content was unreadable), you can see the error message in the detail view. For emails
            stuck in &ldquo;needs review,&rdquo; you can open the review modal directly from the
            Inbound page to resolve flagged items without navigating to the Review queue.
          </p>
          <p className="text-muted-foreground">
            The platform can also store documents for you automatically. If your admin has connected
            <strong>Google Drive</strong> in Settings, every inbound email and its attachments are saved
            into company-specific folders &mdash; organized by company name &mdash; so you always have
            the original source files alongside the extracted data.
          </p>
          <p className="text-muted-foreground mt-2">
            <strong>Mailbox reading</strong> (off by default). Instead of forwarding, each member can connect their own Gmail, Google
            Workspace or Microsoft 365 mailbox in Settings &rarr; Mailbox reading, once an admin has turned it on there. Only messages
            to or from a company contact, a company&rsquo;s own domain or an authorized sender are downloaded; everything else is left
            where it is. Mail you sent counts as your own, mail you received is handled like forwarded mail, and a message in two
            mailboxes is taken once. Check now, read older mail (up to 24 months) or disconnect from the same page.
          </p>
          <p className="text-muted-foreground mt-2">
            Inbound is open to every member by default. An admin can make it <strong>Admins only</strong> in
            Settings &rarr; Feature visibility: members then lose the page, its emails and attachments, and the
            matching tools in a connected chat. The Review queue and company updates are unaffected.
          </p>
        </div>

        <div id="email-detail" className="pl-4 border-l-2 border-border">
          <h3 className="text-base font-medium mb-2 flex items-center gap-2">
            <Mail className="h-3.5 w-3.5 text-muted-foreground" />
            Email Detail
          </h3>
          <p className="text-muted-foreground mb-2">
            Clicking on any email in the Inbound list opens its detail page. At the top you&apos;ll
            see the subject line, sender address, received date, processing status badge, and the
            company the email was matched to (if identified). If processing failed, an error message
            explains what went wrong.
          </p>
          <p className="text-muted-foreground mb-2">
            Below that, the page shows the metrics that were extracted &mdash; a table with each
            metric name, the reporting period, the extracted value, and a confidence indicator (high,
            medium, or low). If there are unresolved review items for this email, they appear next
            with their issue type, context snippet, and action buttons so you can accept, reject,
            edit, or dismiss each one. For new company detections, you can create the company directly
            from this page.
          </p>
          <p className="text-muted-foreground mb-2">
            The detail page also lists any attachments that came with the email (with filename, type,
            and size), the raw email body text, and a collapsible view of the AI&apos;s full response
            for debugging or reference.
          </p>
          <p className="text-muted-foreground">
            <strong>Approve</strong> accepts every open metric review on the email in one click (fund notices stay
            open for their own review). <strong>Process</strong> reruns the email &mdash; automatically (reclassified),
            or forced as reporting, an interaction or a new deal &mdash; replacing its extracted metrics and review
            items; you can also file it without processing, or skip it. If Google Drive is connected,
            <strong> Save to storage</strong> pushes the email and its attachments into the company&rsquo;s folder, and a
            document can be uploaded against the email.
          </p>
        </div>

        <div id="company-updates" className="pl-4 border-l-2 border-border">
          <h3 className="text-base font-medium mb-2 flex items-center gap-2">
            <Newspaper className="h-3.5 w-3.5 text-muted-foreground" />
            Company updates
          </h3>
          <p className="text-muted-foreground">
            Reporting emails become <strong>Company updates</strong> (Portfolio &rarr; Updates): a searchable record of what each company reported, with its attachments. Images and scanned PDF pages are queued for OCR &mdash; transcribed by the AI vision model &mdash; so their text is searchable too. You see the updates of the companies in your entities.
          </p>
        </div>

        <div id="import">
          <h2 className="text-base font-medium mb-2 flex items-center gap-2">
            <Upload className="h-4 w-4 text-muted-foreground" />
            Import
          </h2>
          <p className="text-muted-foreground mb-2">
            <strong>Document upload</strong> matches each file to a company by name and saves it to that company&rsquo;s documents, where the Analyst can use it. It accepts PDF, Word, PowerPoint, Excel, CSV and JPEG/PNG files up to 20 MB; files over 10 MB keep their extracted text only. To have a report&rsquo;s metrics extracted, forward it to the inbound address instead.
          </p>
          <p className="text-muted-foreground mb-2">
            You can also paste data that covers <strong>multiple companies</strong> at once &mdash; for example, rows copied from a spreadsheet or CSV file containing metrics across your portfolio. The system will parse the data, create new companies if they don&apos;t already exist, add new metrics as needed, and populate values for existing companies and metrics. An Email column adds those addresses to the authorized senders.
          </p>
          <p className="text-muted-foreground">
            Additionally, you can paste <strong>investment transaction data</strong> &mdash; rounds, proceeds, valuations, and share prices &mdash; and the AI will parse the entries and match them to your portfolio companies. This is useful for bulk-importing cap table history, backfilling historical rounds, or onboarding an entire portfolio&apos;s investment data at once. Transactions are written to each company&apos;s Investments section automatically.
          </p>
        </div>

        <div id="asks">
          <h2 className="text-base font-medium mb-2 flex items-center gap-2">
            <Send className="h-4 w-4 text-muted-foreground" />
            Asks
          </h2>
          <p className="text-muted-foreground mb-2">
            Asks lets you send reporting request emails to your portfolio companies. This is how you
            kick off a reporting cycle &mdash; compose a message asking companies to send in their latest
            numbers, select which companies should receive it, and send it out. The system tracks each
            request so you know what was sent and when.
          </p>
          <p className="text-muted-foreground mb-2">
            The <strong>email composer</strong> takes a plain-text subject and body, pre-filled from your last ask.
            Set the from name and address, the reporting period and the date responses are due, add CC and BCC,
            and send yourself a test first. Emails go out through whichever outbound provider your admin has
            configured (Gmail, Outlook, Resend, or Postmark). With Gmail or Outlook, asks go out from a person&rsquo;s own
            mailbox and replies come back to it.
          </p>
          <p className="text-muted-foreground mb-2">
            Each request is logged with its recipient list, send timestamp, and delivery results. You
            can view past requests to see the full history of reporting asks. The <strong>response tracker</strong> is a
            grid of companies by quarter, each marked yes, no, n/a or waived, so you can see who still owes a report.
            Operational reminders (Settings) can email you when it&rsquo;s time to send the quarterly ask and which
            companies haven&rsquo;t responded by the due date.
          </p>
          <p className="text-muted-foreground mb-2">
            <strong>Follow-ups</strong> (optional) chase companies that haven&rsquo;t answered by the due date. A follow-up can list
            only the metrics a company still owes (<code className="font-mono text-xs">{'{{missingMetrics}}'}</code>), go to companies
            that reported part of the period, and reply in the same thread as the original ask. The <strong>completeness grid</strong>
            shows company by metric for a quarter, with a shortcut to ask only the companies with gaps. Requests go to the contacts
            marked to get them.
          </p>
          <p className="text-muted-foreground">
            When companies reply to your ask email with their report, those replies flow into the
            Inbound pipeline automatically (assuming the sender is on the authorized senders list and
            replies to the configured inbound address). The full loop &mdash; ask, receive, parse,
            review &mdash; is designed to work end to end with minimal manual effort.
          </p>
        </div>

        <div id="settings">
          <h2 className="text-base font-medium mb-2 flex items-center gap-2">
            <Settings className="h-4 w-4 text-muted-foreground" />
            Settings
          </h2>
          <p className="text-muted-foreground mb-2">
            Everyone can set their display name, two-factor authentication, note notifications, and their own API and MCP keys; non-admins can also connect their own Affinity key and read the AI summary prompt.
          </p>
          <p className="text-muted-foreground mb-2">
            Admins configure the <strong>organization</strong> &mdash; fund name, logo and address, the sign-in page, appearance (accent colour), currency, team and roles, AI providers (Anthropic, OpenAI and/or OpenRouter), inbound email (Postmark or Resend) and authorized senders, outbound email (Gmail, Outlook, Resend or Postmark), mailbox reading, Slack, authentication email templates, file storage (Google Drive), analytics, usage tracking, operational reminders, Agent access and the version card &mdash; and turn on each <strong>product</strong>.
          </p>
          <p className="text-muted-foreground mb-2">
            <strong>AI providers have no default model.</strong> After saving a key, choose a model from the provider&rsquo;s current
            list; until one is chosen, AI features stop and say so. Settings flags a chosen model the provider has retired or is
            retiring. Everyone can also pick their navigation layout in <strong>Settings &rarr; Layout</strong>: the sidebar, a fixed
            sidebar, or a top menu.
          </p>
          <p className="text-muted-foreground mb-2">
            Each product group has a <em>Turn on</em> button and a row per feature, set to members, admins only, or off: <strong>Portfolio reporting</strong> (default metrics, the AI summary prompt, dashboard entities), <strong>Investment workflow</strong> (deal screening, external deal research, known referrers, AI models, diligence schemas, style anchors, defaults and caps, the Affinity connection), <strong>LP Reporting</strong> (the LP portal), and <strong>Fund operations</strong> &mdash; whose accounting configuration lives on each entity&rsquo;s Admin page. A danger zone at the end of the organization settings permanently deletes all fund data.
          </p>
          <div id="access" className="pl-4 border-l-2 border-border mb-2">
            <h3 className="font-medium mb-1">Access</h3>
            <p className="text-muted-foreground mb-2">
              Two questions decide what a member sees, and both must say yes. <strong>Which areas</strong>:
              portfolio, deal flow, diligence, accounting, the management company, LP capital, GP economics,
              LP relations, compliance, tax, admin and Audit &mdash; each none, read, or read &amp; write. <strong>Whose data</strong>:
              All entities (including ones added later, and items assigned to none), specific funds, SPVs and
              entities, or none. Set both in <strong>Settings &rarr; Team &rarr; Access</strong>; the first column
              is the member&rsquo;s entities. Approving a join request asks which entities the person can see,
              and new members start with none. Admins always see everything.
            </p>
            <p className="text-muted-foreground mb-2">
              On a company two funds hold, a Fund I member sees the company, its updates and KPIs, and Fund
              I&rsquo;s position and books &mdash; not Fund II&rsquo;s, nor that Fund II holds it. Deals and diligence
              records belong to an entity (unassigned ones are visible to admins until assigned); an LP shows
              only their positions in your entities; notes, documents and emails follow their company or
              entity; and the Analyst, MCP, the Claude and ChatGPT connections and API keys see exactly
              what the member sees. Something you cannot see is simply &ldquo;not found&rdquo;.
            </p>
            <p className="text-muted-foreground mb-2">
              <strong>Presets and end dates.</strong> <em>Apply a preset</em> sets a member&rsquo;s grants in one step for a CFO, fund
              administrator, tax preparer, auditor, compliance vendor, investment team member or investor relations. <strong>Access
              ends</strong> sets a date after which a member can no longer reach the fund. <strong>Engagements</strong> group the people
              from one outside firm under one last day, with an activity log of what they did. Each entity a member is granted can be
              capped at <strong>Propose</strong> or <strong>Read</strong>, and <em>Read &amp; propose</em> on accounting lets someone
              put journal entries forward as drafts for another person to post. Audit has its own row (see
              <a href="#audit" className="underline underline-offset-4 hover:text-foreground"> Audit</a>).
            </p>
            <p className="text-muted-foreground mb-2">
              <strong>Linked sign-ins.</strong> Someone who works for several funds on this deployment, such as a fund administrator,
              can link their sign-ins under Settings &rarr; Linked sign-ins (a code from one fund, entered in another; codes expire in
              ten minutes). One Claude or ChatGPT connection then switches between those funds, acting in each with that fund&rsquo;s
              own access. Admins see who has linked under Team, and can switch linking off for the fund.
            </p>
            <p className="text-muted-foreground">
              <strong>Feature visibility</strong> is the ceiling above all of it: a feature is on for members,
              admins only, or off &mdash; and off denies it to everyone, admins included, without deleting data.
            </p>
          </div>
          <div id="digests" className="pl-4 border-l-2 border-border mb-2">
            <h3 className="font-medium mb-1">Digests &amp; Slack</h3>
            <p className="text-muted-foreground mb-2">
              In <strong>Settings &rarr; Digests</strong>, each person can turn on a daily digest, a weekly digest (on the weekday they
              pick), both or neither, and choose what goes in each: changes waiting for their approval, new company updates, the
              largest KPI moves, unusual values in Review, team notes, company news, the quarter close, administrator statement review
              and deadlines. Only what your access covers is offered, cut to your entities. A digest with nothing in it is not sent;
              <strong> Send me one now</strong> sends one at once.
            </p>
            <p className="text-muted-foreground">
              Each digest goes by email, as a Slack direct message, or both. An admin sets up the fund&rsquo;s own Slack app in
              <strong> Settings &rarr; Slack</strong> (DOCS.md has the manifest), and members are found in Slack by their account email.
              With <strong>Approve from Slack</strong> on (off by default), each waiting change in a Slack digest has Approve and Reject
              buttons, decided under the same rules as the Approvals page; publishing to LPs is still approved in the app. Over MCP,
              ask for your digest any time, or change your digest settings from the chat.
            </p>
          </div>
          <p className="text-muted-foreground">
            For detailed technical setup instructions &mdash; configuring Supabase, environment
            variables, encryption keys, email providers, deployment, and more &mdash; see DOCS.md in the{' '}
            <a
              href="https://github.com/tdavidson/portfolio"
              target="_blank"
              rel="noopener noreferrer"
              className="text-foreground underline underline-offset-4 hover:text-foreground/80"
            >
              repository on GitHub
            </a>
            .
          </p>
        </div>

        <div id="notes">
          <h2 className="text-base font-medium mb-2 flex items-center gap-2">
            <MessageSquare className="h-4 w-4 text-muted-foreground" />
            Notes
          </h2>
          <p className="text-muted-foreground mb-2">
            Notes are on each company&apos;s detail page, on the Notes page, and in a notes panel on the
            Portfolio, Investments, Asks, Interactions, Compliance, LPs and deal pages. They provide a lightweight way for team members
            to share observations, context, and follow-up items without leaving the platform.
          </p>
          <p className="text-muted-foreground mb-2">
            On a company detail page, the notes panel appears on the right side on desktop or can be
            toggled via a chat button on mobile. Notes here are specific to that company &mdash; use
            them for takeaways from founder calls, questions to raise at the next board meeting, context
            on a metric anomaly, or anything else your team should know about that particular investment.
            On the Portfolio dashboard, the shared notes section is for fund-level observations that
            apply across the portfolio: market trends, cross-company themes, reminders for the next
            investment committee, or general team updates.
          </p>
          <p className="text-muted-foreground mb-2">
            The Notes page is a centralized feed that collects all notes across the fund in one place.
            You can filter by All notes, General (fund-level) notes, or just notes where you were
            @mentioned. Each note shows the author, timestamp, its entity, and which company it belongs to (if
            any), with unread notes highlighted so you can quickly catch up on what you&apos;ve missed. Reply to
            a note to keep a thread together, and pin the ones that should stay at the top.
          </p>
          <p className="text-muted-foreground mb-2">
            Notes support <strong>@mentions</strong> &mdash; type <strong>@</strong> while writing a note
            to see a dropdown of team members, then select a name to mention them. Mentioned team members
            are highlighted in the note text and can receive email notifications depending on their
            preferences.
          </p>
          <p className="text-muted-foreground mb-2">
            You can also <strong>follow companies</strong> to stay informed about notes posted on companies
            you care about, even if you aren&apos;t directly mentioned. When someone posts a note on a
            company you follow, you&apos;ll receive a notification.
          </p>
          <p className="text-muted-foreground mb-2">
            Notification preferences are managed in <strong>Settings</strong> under your user profile.
            Choose <em>All notes</em>, <em>@Mentions &amp; followed companies</em> (and pick the companies to
            follow), or <em>None</em>, which sends nothing.
          </p>
          <p className="text-muted-foreground">
            All notes show the author&apos;s display name and timestamp. Team members can edit or
            delete their own notes. Each note belongs to an entity, and only people who can see that entity
            read it.
          </p>
        </div>

        <div id="interactions">
          <h2 className="text-base font-medium mb-2 flex items-center gap-2">
            <Handshake className="h-4 w-4 text-muted-foreground" />
            Interactions
          </h2>
          <p className="text-muted-foreground mb-2">
            Interactions gives GPs a searchable log of all conversations and introductions with portfolio
            companies. When a GP BCCs the fund&apos;s inbound email address on a conversation, the system
            automatically detects that the sender is a fund member, classifies the email as a CRM interaction
            (not a metrics report), and uses AI to extract a summary and identify any introductions.
          </p>
          <p className="text-muted-foreground mb-2">
            The inbound classifier decides whether an email is a report, an interaction, a deal or something
            else; mail from fund members leans toward interactions. No manual tagging is required.
          </p>
          <p className="text-muted-foreground mb-2">
            For each interaction, the AI generates a short summary, detects whether the email contains an
            introduction between parties, and extracts the names and context of anyone being introduced.
            Interactions are linked to portfolio companies when possible, so you can see all conversations
            related to a specific company.
          </p>
          <p className="text-muted-foreground mb-2">
            The Interactions page shows all logged interactions across the fund. Filter by tag &mdash; intro,
            hiring, strategy, fundraising, product, partnership, legal, operations &mdash; for the tags present. Each entry shows the date, linked company,
            subject line, AI summary, and an intro badge when introductions were detected. Click the intro
            details to expand and see the names, emails, and context of introduced contacts.
          </p>
          <p className="text-muted-foreground mb-2">
            On each company&apos;s detail page, a <strong>Recent interactions</strong> section shows the
            latest interactions for that company, with intro entries highlighted in a distinct style. A
            &ldquo;View all&rdquo; link takes you to the full interactions list.
          </p>
          <p className="text-muted-foreground">
            The fund&apos;s inbound email address is displayed at the top of the Interactions page for
            easy reference and can be copied with one click. Simply BCC this address on any email conversation
            you want to log.
          </p>
        </div>

        <div id="deals">
          <h2 className="text-base font-medium mb-2 flex items-center gap-2">
            <Lightbulb className="h-4 w-4 text-muted-foreground" />
            Deals
          </h2>
          <p className="text-muted-foreground mb-2">
            Deals is the inbound side of deal flow &mdash; cold pitches, partner-forwarded intros, and
            scout submissions arrive at your existing inbound email address and are screened against your
            fund&apos;s thesis before they reach a partner&apos;s inbox. Every inbound email runs through a
            content-aware classifier that decides between five destinations: <strong>reporting</strong> (portfolio
            metrics), <strong>interactions</strong> (CRM-style emails from fund members),
            <strong> deals</strong> (a company pitching the fund), <strong>diligence</strong> (an email about a company
            already in diligence), or <strong>other</strong> (newsletters, recruiter spam, vendor pitches &mdash; filed
            without processing). Sender identity is a strong signal but not a hard rule, so a
            partner forwarding a cold pitch lands in Deals where it belongs.
          </p>
          <p className="text-muted-foreground mb-2">
            For each pitch routed to Deals, a single AI call extracts company name, founder, intro source,
            referrer when applicable, stage, industry, raise size, a 100&ndash;150 word company summary, and a
            thesis-fit analysis with a fit score (strong, moderate, weak, out of thesis). Out-of-thesis pitches
            auto-archive and surface in a weekly digest email so partners can sanity-check without eyeballing
            every cold pitch. Founders can also submit pitches directly via a public form at a per-fund URL
            &mdash; admins generate or rotate the URL in Settings. <strong>New deal</strong> adds one by hand, and each
            deal belongs to an entity. <strong>External deal research</strong> runs web research on the founders and
            company for deals at or above a fit threshold you set in Settings.
          </p>
          <p className="text-muted-foreground mb-2">
            The Deals page lists active pitches as a sortable table or a kanban board (drag-and-drop across
            status columns New, Reviewing, Advancing, Met, Diligence, Invested and Passed); moving a deal to
            Diligence opens a diligence record pre-filled from it. Click a pitch to see the summary,
            thesis-fit analysis, source email, attachments, founders, intro source, and a deal-scoped Analyst
            chat that knows the pitch and your thesis.
          </p>
          <p className="text-muted-foreground">
            Settings &rarr; Investment Workflow controls the investment thesis, screening prompt, public submission token,
            and the Known Referrers list (scouts and friends-of-fund whose intros bias toward Deals).
            Uncertain items go to a Review queue with the top two predicted destinations for one-click
            resolution &mdash; nothing is silently dropped.
          </p>
        </div>

        <div id="diligence">
          <h2 className="text-base font-medium mb-2 flex items-center gap-2">
            <Microscope className="h-4 w-4 text-muted-foreground" />
            Diligence
          </h2>
          <p className="text-muted-foreground mb-2">
            Diligence is the pre-investment workflow: when a deal is worth real time, you create a diligence
            record, upload the data room, and run a schema-driven agent that ingests the
            documents, conducts external research, asks partner Q&amp;A, drafts a structured memo, scores it
            per your rubric, and renders to Word or Google Docs. Each diligence record has Checklist, Data Room,
            Research, Founders, Scoring, Memo and Settings tabs. The checklist is assessed against the data room
            (found, partial, missing, n/a); documents are categorized; call recordings are transcribed; notes and
            files can be imported from Affinity; inbound emails about the deal can be accepted into its data room;
            and each deal shows its token, cost and time usage.
          </p>
          <p className="text-muted-foreground mb-2">
            The agent is operated by <strong>seven YAML/MD configuration files</strong> (&ldquo;schemas&rdquo;)
            that admins edit per-fund through an in-app editor under Settings &rarr; Investment Workflow &rarr; Diligence &rarr; Schemas:
            instructions, rubric, qa_library, data_room_ingestion, research_dossier, memo_output, and
            style_anchors. The schema editor is a plain-text editor with inline YAML syntax validation and
            version history; rolling back to a prior version is one click. Defaults are seeded automatically
            the first time you open the editor, so you can run the agent immediately and customize as you go.
          </p>
          <p className="text-muted-foreground mb-2">
            <strong>Style anchors</strong> are uploaded reference memos that teach the agent your firm&apos;s
            voice. Upload 3&ndash;8 prior memos in Settings &rarr; Investment Workflow &rarr; Diligence &rarr; Style anchors, tag each
            with vintage, sector, voice representativeness, and partner notes, and the agent uses them to
            match structure and tone during drafting. Reference memos teach voice &mdash; they never supply
            facts to a new memo.
          </p>
          <p className="text-muted-foreground mb-2">
            The agent runs in six stages: <strong>Ingest</strong> (classify each doc, extract claims, run gap
            analysis), <strong>Research</strong> (verify or contradict claims, build a competitive map,
            compile founder dossiers), <strong>Q&amp;A</strong> (next-best partner questions per the qa_library
            with skip logic against ingestion + research), <strong>Draft</strong> (assemble paragraphs with
            paragraph-level citations), <strong>Score</strong> (rate each rubric dimension; partner-only
            dimensions like team get null score with supporting material), <strong>Render</strong> (markdown,
            .docx download, or native Google Doc). Long stages run as background jobs that start as soon as they are
            queued; a job still waiting after a minute shows <strong>Start now</strong> on the deal page, which presses itself once.
          </p>
          <p className="text-muted-foreground mb-2">
            The memo editor is a two-pane view: rendered memo on the left with inline citation markers and
            visual treatment for projections, unverified claims, and contradictions; paragraph inspector and
            partner-attention sidebar on the right. Partners edit any paragraph (it flips to
            <em>partner_edited</em> origin), update rubric scores by hand, work through the attention queue
            (must-address / should-address / FYI), and finalize when ready &mdash; finalizing locks the draft.
            Recommendation and team scoring are partner-only and can never be set by the agent.
          </p>
          <p className="text-muted-foreground">
            Across all your active deals, the <strong>Inbox</strong> aggregates open partner-attention
            items so you can triage them in one pass. The <strong>Analytics</strong> view shows the agent
            funnel (created &rarr; ingestion &rarr; research &rarr; Q&amp;A &rarr; draft &rarr; finalized
            &rarr; won) with drop-off percentages, time-in-stage medians, win/loss by sector, and throughput
            per lead partner. Settings &rarr; Investment Workflow &rarr; Diligence &rarr; Defaults &amp; caps
            sets per-deal and monthly token caps (with a current-month usage bar), the research web-search toggle
            and the transcription check; <em>Per-stage AI models</em> picks a model per stage &mdash; e.g. a cheap
            model for ingest, a stronger one for draft. A stage left unset takes a model from the provider&rsquo;s current list in the
            fund model&rsquo;s family (a faster one for reading documents, the fund&rsquo;s own for drafting), and the page shows which.
            From Claude or ChatGPT you can also ask the assistant to run a stage on its own model, even when the fund has a key; the
            fund&rsquo;s cost caps then don&rsquo;t apply.
          </p>
          <p className="text-muted-foreground mt-2">
            <strong>Rounds.</strong> Diligence runs in rounds: the first data room, a follow-up request, continued diligence. Each
            round has a name, an open or closed status, the partners&rsquo; decision (advance, hold, pass, invest) and notes.
            <strong> Start the next round</strong> closes the current one, builds the follow-up request list for the company (checklist
            items still missing or partial, open attention items and the gaps the data room and research found, with a copy-as-text
            button) and opens the next round from the evidence, memo and scores so far. Documents, notes and attention items record the
            round they arrived in, each round shows what is new, changed or resolved since the last, and the Data Room filters by round.
            A closed round&rsquo;s memo and scoring table are kept as they were; the Memo and Scoring tabs switch between rounds.
          </p>
          <p className="text-muted-foreground mt-2">
            <strong>One memo, revised each round.</strong> In a later round the agent revises the prior memo: paragraphs whose evidence
            did not change stay word for word, the rest are rewritten, and &ldquo;What changed since Round N&rdquo; opens the memo. A
            partner&rsquo;s own paragraphs are never rewritten; when the evidence under one changes, the partner gets an attention item.
          </p>
          <p className="text-muted-foreground mt-2">
            <strong>The fund&rsquo;s memo voice and design.</strong> In Settings &rarr; Investment Workflow &rarr; Diligence, learn a
            <strong> memo voice</strong> (voice, house rules and examples) from the fund&rsquo;s sample memos with its own AI, edit it and
            save it; the draft stage writes in it. Pick one sample memo (a Word file) as the <strong>design template</strong>, and the
            Word export writes each memo into that file&rsquo;s styles, header, footer and first page. The memo editor also exports to
            PDF and Markdown, and reads a partner&rsquo;s edited Word file back in, matched paragraph by paragraph.
          </p>
          <p className="text-muted-foreground mt-2">
            <strong>Specter.</strong> When an admin turns Specter on for the fund, each member can connect their own Specter account in
            Settings. Diligence Q&amp;A can then look companies up in Specter (read-only), and <strong>Save Specter profile</strong> on a
            deal writes the company&rsquo;s Specter profile into its data room for ingest.
          </p>
        </div>

        <div id="investments">
          <h2 className="text-base font-medium mb-2 flex items-center gap-2">
            <DollarSign className="h-4 w-4 text-muted-foreground" />
            Investments
          </h2>
          <p className="text-muted-foreground mb-2">
            Investments lists every holding &mdash; companies, fund holdings and digital assets &mdash; at cost and value, with a per-vehicle summary (MOIC, IRR and, where the books exist, TVPI, DPI and RVPI) and two charts. One <strong>Add</strong> menu creates a company, fund holding, digital asset or vehicle. <strong>Filters</strong> narrow it by vehicle type, status and individual entity, and each vehicle&rsquo;s name opens its entity page.
          </p>
          <p className="text-muted-foreground mb-2">
            The holdings chart switches between <strong>Value</strong> (fair value against current cost) and <strong>Multiple</strong> (gross multiple &mdash; proceeds plus fair value over invested &mdash; against 1.0x). The multiple view follows the Status filter, so <em>All</em> includes exits and write-offs.
          </p>
          <p className="text-muted-foreground mb-2">
            A direct deal or SPV whose holdings carry no figures yet &mdash; none recorded, or set up but never given an investment, proceeds or a mark &mdash; is shown as a <strong>Deal vehicle</strong> at the sum of its LP positions: paid-in as invested, distributions as proceeds, NAV as value. The moment any of its holdings has a figure, the holdings take over, so nothing is counted twice.
          </p>
          <p className="text-muted-foreground mb-2">
            On each <strong>company detail page</strong>, the Investments section holds the fund&rsquo;s transactions with that company: investments, conversions, proceeds and escrow receipts, valuation updates, rounds, share splits and income. Each one posts its entry to the entity&rsquo;s books. Summary metrics &mdash; total invested, current FMV, MOIC, and total realized &mdash; are shown above the transaction table.
          </p>
          <p className="text-muted-foreground mb-2">
            An exit paid partly in the <strong>buyer&rsquo;s shares</strong> records that part as consideration in kind: the gain is
            realized on the whole price, and the shares received become a new holding at their fair value, with no cash moving.
            <strong> Transfer cost</strong> on a holding&rsquo;s Investment details moves cost from one holding to another in the same
            entity with no cash and no gain (for example when a position is restructured into a new company). The source&rsquo;s cost
            goes down with nothing realized and the target&rsquo;s starts on the transfer date, so neither reports proceeds it never
            received. A journal entry that only moves cost between two holdings is read as a transfer when it is posted or imported.
          </p>
          <p className="text-muted-foreground mb-2">
            An asset received in kind (stock in an acquisition, tokens or a stablecoin returned by a fund) can name the
            <strong> exit that paid for it</strong>. Linked, the exited holding is credited with the value, the received holding carries
            it as its basis, and the fund&rsquo;s totals count it once, not as both cash realized and a new investment. Such rows are
            tagged <em>In kind</em>. A refund of contributions from a fund you hold is its own notice kind: it lowers contributions
            instead of counting as a distribution.
          </p>
          <p className="text-muted-foreground">
            Anyone with write access to investments can add, edit or delete transactions. For exited companies the FMV reflects total realized proceeds; for written-off companies it shows zero; and for active companies it uses the latest share price multiplied by the shares still held &mdash; or, where no share price has been recorded, the remaining cost plus its marks. Investment data can also be bulk-imported via the Import page by pasting transaction data from a spreadsheet.
          </p>
        </div>

        <div id="valuation-support" className="pl-4 border-l-2 border-border">
          <h3 className="text-base font-medium mb-2">Valuation support</h3>
          <p className="text-muted-foreground mb-2">
            <strong>Portfolio &rarr; Valuation support</strong> gathers the evidence behind each mark for an entity and a period end:
            cost and fair value, the last mark and its basis, mark changes booked in the period, the latest figures the company
            reported (linked to the email they came from), a fund holding&rsquo;s latest NAV statement, and the round and period
            documents on file. It flags a holding with no figures within six months, a mark older than the period, a manual mark
            change with no note or document, and a company investment with no round document.
          </p>
          <p className="text-muted-foreground">
            <strong>Download pack</strong> gives one ZIP with a PDF (a cover, a summary table and a page per holding) and each
            holding&rsquo;s documents, for an auditor or valuation committee. <strong>Ask for what&rsquo;s missing</strong> opens Asks
            with the flagged companies selected and a message listing what each one owes.
          </p>
        </div>

        <div id="wallets" className="pl-4 border-l-2 border-border">
          <h3 className="text-base font-medium mb-2">Wallets</h3>
          <p className="text-muted-foreground mb-2">
            <strong>Wallets</strong> keeps each on-chain address or exchange account like a bank account: its full history of token
            movements, read from the chain (Zerion for EVM chains and Solana, a public explorer for Bitcoin), from an exchange&rsquo;s
            read-only API key (Gemini, Auditor role), or imported from a CSV. Each movement is classified (buy, sell, swap, between
            your own wallets, transfer, income, fee), and spam and look-alike-address dust is set aside on its own.
          </p>
          <p className="text-muted-foreground mb-2">
            The <strong>Tokens</strong> tab maps each token to the holding it is reported under (a digital asset, or a portfolio
            company whose token it is) and to the fund&rsquo;s own <strong>asset groups</strong>, which subtotal the schedule of
            investments. A group marked <strong>Cash equivalent</strong> (stablecoins) shows on the balance sheet as cash
            equivalents; an admin can also show all digital assets as their own balance sheet line. Both are presentation only.
          </p>
          <p className="text-muted-foreground mb-2">
            <strong>Statement</strong> shows one wallet&rsquo;s period: each token&rsquo;s opening units, what came in and went out,
            the closing units, and what the chain reports beside them. <strong>Composition</strong> values the holdings on any date
            by token, group, holding, custodian (on chain or which exchange), wallet or chain, at each holding&rsquo;s daily price, and
            can compare with an earlier date. The <em>Token composition</em> starter view puts the same figures into a custom view.
          </p>
          <p className="text-muted-foreground">
            The <strong>Books</strong> tab sets up token prices (DefiLlama, with CoinGecko as the fallback), stored on the schedule
            you choose and fetched for any date on demand. Each pricing day also books its entries: the wallets&rsquo; classified
            movements up to that day and every token holding&rsquo;s mark at its price, staged as draft journal entries to review and
            post (or posted straight away, or prices only, as an admin chooses). <strong>Book entries for a date</strong> does the same
            for any date, and <strong>Book marks for a date</strong> reviews marks by hand and books the ones you pick. The same tab runs the
            <strong> cutover</strong>: an entity that carried its tokens as one lump holding moves to one holding per token on a date,
            by cost transfer, with each token marked to its price that day. After that, <strong>Post</strong> on the Ledger tab turns
            classified movements into holding transactions and their journal entries, after a review of what each would write. The
            close warns about movements not yet posted, units that differ from the chain or from the books, and token holdings with
            no price at period end.
          </p>
        </div>

        <div id="funds">
          <h2 className="text-base font-medium mb-2 flex items-center gap-2">
            <Briefcase className="h-4 w-4 text-muted-foreground" />
            Financials
          </h2>
          <p className="text-muted-foreground mb-2">
            <strong>Financials</strong> lists every fund, SPV, GP entity, individual and management company you can see, grouped by
            entity group, each with links to its pages: admin, bank transactions, receipts, partnership expenses, capital accounts,
            journal, general ledger, close, schedule of investments, fund performance (committed, called, distributed, NAV, DPI, TVPI
            and IRR from the books, with a <em>Net to LP</em> lens), forecast, financial statements and tax. Picking a section in the
            sidebar first shows the same list, with each name opening that section. The <strong>Admin</strong> page keeps the full
            table of every entity&rsquo;s books and what needs attention.
          </p>
          <div id="accounting" className="pl-4 border-l-2 border-border mb-2">
            <h3 className="font-medium mb-1">Accounting is always on</h3>
            <p className="text-muted-foreground mb-2">
              Every entity keeps double-entry books from the day it is created. Recording an investment, an
              exit, a mark, a conversion or a capital call posts its entry; a bank row matching one is linked to
              it rather than booked twice; and each income or expense entry is allocated to the partners as it
              posts. So the books are complete whether or not anyone opens them. The <strong>Accounting</strong> 
              switch (Settings &rarr; Feature visibility, or <em>Turn on Fund Operations</em>) only decides whether
              the pages are shown &mdash; like Investments and LP capital tracking.
            </p>
            <p className="text-muted-foreground mb-2">
              <strong>Bringing in history:</strong> on the entity&rsquo;s status page, <em>Review and book</em> 
              lists investment history already in the tracker, lets you pick what to book, and books it; <em>Migrate from QuickBooks</em> imports a general
              ledger; the bank page takes a CSV or a table copied straight from your bank&rsquo;s website; and 
              <em>Opening balances</em> takes over at a cutover date. An administrator&rsquo;s statement can be kept
              beside the books as dated positions and reconciled against them.
            </p>
            <p className="text-muted-foreground">
              <strong>Close</strong> reviews and locks each month: drafts and suggested recurring entries can be
              posted right there, it reconciles ledger cash to the bank feed, trues up carried interest, and
              lists every partner allocation in the month. The full guide is ACCOUNTING.md in the repository.
            </p>
            <p className="text-muted-foreground mt-2">
              <strong>Status warnings say what to do.</strong> Each warning on an entity&rsquo;s status page links to where it is
              fixed. Investment history not on the ledger opens <em>Review and book</em>, which lists each item a run would book
              (date, company, what it books, amount) and books only the ones you tick; items with nothing to book are listed apart
              and need no action. An exit with escrow shows what the books put in cash and in escrow and opens the company to edit
              it. Imported balances that differ from the books name the partners, the amount and the date, and open that import on
              the LP capital page. Partners&rsquo; capital that reaches no partner names the postings behind the gap.
            </p>
            <p className="text-muted-foreground mt-2">
              <strong>Statements fold their detail.</strong> On Financial statements and the forecast&rsquo;s statements, per-company
              sub-accounts collapse into one line with their sum; click a line to open it, or use <em>Show details</em> /
              <em> Hide details</em> for all of them. The statement of changes in partners&rsquo; capital folds the same way. The
              general ledger downloads to Excel as well as CSV.
            </p>
            <p className="text-muted-foreground mt-2">
              <strong>Receipts and partnership expenses.</strong> On the management company, Receipts keeps receipts emailed in or
              uploaded, attached to the entries they support (elsewhere the page appears only while one is waiting). Partnership
              expenses, on the management company or a GP entity, bills the funds for expenses it paid on their behalf with a
              quarterly <em>partnership invoice</em>: pick the date range and allocation basis, add or remove expenses and credit or
              adjustment lines, and expenses not billed yet carry to the next invoice. Each entity has a <strong>mailing
              address</strong> (Edit vehicle, or the letterhead dialog), which its invoices, notices, statements and letters print; an
              issued invoice keeps the addresses it was issued with until you choose <em>Reprint addresses</em>, and prints the dates it
              bills. From Claude or ChatGPT, ask for an invoice&rsquo;s PDF and you get a link that works for an hour.
            </p>
            <p className="text-muted-foreground mt-2">
              <strong>Management fee schedule.</strong> On an entity&rsquo;s Allocation terms page, the fee terms are written out as
              periods an admin can edit: due date, rate, basis, the capital it is calculated on, the fee, and per-partner lines for a
              later closer&rsquo;s catch-up, equalization and adjustments. Posting a period books the fund&rsquo;s fee with each partner
              charged their lines and, when there is one, the management company&rsquo;s receivable, and makes an invoice PDF. A vehicle
              can draft or post periods on their due dates, get reminders before each one, and spread a fee billed in advance over its
              months.
            </p>
            <p className="text-muted-foreground mt-2">
              <strong>Recurring entries.</strong> The journal&rsquo;s <em>Recurring</em> tab holds entries that repeat monthly,
              quarterly, every six months or yearly on a chosen day: an accrued expense, a prepaid release, loan interest, the monthly
              fee spread. Each one reminds you, saves a draft or posts on its due dates. Dates before it was switched on are never
              booked by themselves; they are listed as missed, for you to review and book.
            </p>
            <p className="text-muted-foreground mt-2">
              <strong>Credit facilities.</strong> A subscription line or other borrowing is a register on the capital accounts page:
              its terms, and each draw, repayment, interest payment and fee, each posting its entry or linking one already booked.
            </p>
            <p className="text-muted-foreground mt-2">
              <strong>Statement review.</strong> On a vehicle&rsquo;s <em>Statement review</em> page, check the administrator&rsquo;s
              quarterly package before you rely on it. The package is read from the vehicle&rsquo;s documents (by the fund&rsquo;s AI,
              or by your assistant when there is no key), and every figure is checked against the page it cites. The review then
              checks that totals foot, partners sum to the fund, capital accounts roll forward and carry on from the last review, and
              every partner is there; compares contributions, distributions, cash and the schedule of investments with the books, bank
              feed and portfolio; and checks the management fee, carry and allocations against the vehicle&rsquo;s terms. Each finding is
              open, explained, asked or accepted, with a note, and decisions carry to the next run of the same period. Open findings
              become questions for the administrator, grouped by document. Once nothing is open the review can be signed off, which
              freezes it. Export it as PDF or Markdown. Per-vehicle settings hold the materiality, instructions, watched accounts and
              known adjustments.
            </p>
            <p className="text-muted-foreground mt-2">
              <strong>GP economics</strong> (carry terms, carry accrued and paid per partner, per-deal carry and GP
              entity ownership) and <strong>Tax reporting</strong> (Schedule K-1 packages per vehicle and tax year,
              the allocation behind them, and delivery to the LP portal) are separate switches, so someone can keep
              the books without seeing the partners&rsquo; carry.
            </p>
            <p className="text-muted-foreground mt-2">
              <strong>Capital calls and distributions</strong> are issued from an entity&rsquo;s Capital accounts (or its
              Admin page): as an amount or a percentage of commitments, split pro-rata, or <em>pasted from a
              spreadsheet</em> &mdash; a partner column, an amount, and optionally what was paid and when. The sheet fills
              each partner&rsquo;s line for you to check, and anything already paid is recorded as a receipt when you
              issue, so the call shows who has paid from the start.
            </p>
            <p className="text-muted-foreground mt-2">
              <strong>Paying a distribution.</strong> Before declaring, the preview lists what would stop or should worry it, and
              <em> Calculation (.xlsx)</em> shows the waterfall partner by partner. After declaring, mark the calculation reviewed, check
              the administrator&rsquo;s distribution file against the books, and download the <em>payout sheet</em> (admins), which uses
              each partner&rsquo;s bank details: entered by an admin, encrypted, verified by a recorded callback, and never entered or
              revealed from a chat. A declared distribution with no payments against it can be voided. A close through the fund&rsquo;s
              end date books any carry paid beyond the entitlement as owed back by the GP.
            </p>
          </div>
        </div>

        <div id="forecast">
          <h2 className="text-base font-medium mb-2 flex items-center gap-2">
            <Lightbulb className="h-4 w-4 text-muted-foreground" />
            Forecast
          </h2>
          <p className="text-muted-foreground mb-2">
            One plan of the whole entity, built on the posted books and never written to them: its key figures on top
            (forecast gross MOIC, LP TVPI and IRR, distributions and carry to come) and four tabs &mdash;
            <strong> Charts</strong> (cash flows and multiples by year with their simulated ranges, revenue and
            expenses, cash, committed capital usage, simulated outcomes), <strong>Investments</strong> (current and
            planned deals, each with its hold period and forecast multiple), <strong>Capital planning</strong> (calls,
            fees and expenses, and investment, actual and forecast, over the selected dates) and
            <strong> Financials</strong> (income statement and statement of cash flows on an accrual or cash basis,
            the balance sheet at the end of each period, and journal entries). The date range and month/quarter/year apply on every tab.
            A management company has no portfolio, so it gets Charts, Financials and Capital planning, which there
            shows its cash: income received, expenses paid, money to and from its funds and owners, ending cash and
            the lowest point in the range.
          </p>
          <p className="text-muted-foreground mb-2">
            Investments and exits are entered on Investments; fees and expenses are rules on Financials (any month can
            be overridden); calls and distributions follow a policy (a cash reserve, a payout lag) with any month set by
            hand, and the waterfall works out the carry on what is distributed. <strong>Scenario</strong> saves the plan
            as a scenario or as the budget actuals are compared against, copies it as a new scenario, or drafts one with
            the Analyst. Settings hold the return assumptions, the calls and distributions policy, and
            <strong> entity links</strong> &mdash; which fund pays which management company its fee.
          </p>
          <p className="text-muted-foreground">
            The Analyst can change any of it &mdash; deals, exits, return assumptions, fees, calls, scenarios &mdash;
            as drafts you approve; a connected agent (MCP) can do the same directly with write access.
          </p>
        </div>

        <div id="management-company">
          <h2 className="text-base font-medium mb-2 flex items-center gap-2">
            <Briefcase className="h-4 w-4 text-muted-foreground" />
            Management company
          </h2>
          <p className="text-muted-foreground mb-2">
            The management company is the firm&rsquo;s own operating entity &mdash; the company that
            employs the team, collects the management fee and pays the rent &mdash; as opposed to the
            funds it manages. It is listed on Financials with the other entities, though it has
            no commitments, no NAV, no TVPI and no limited partners. Switch it on under Settings &rarr; Fund
            Operations, then add a vehicle of type <strong>Management company</strong> from Investments or Start:
            its chart of accounts is there from creation. Members also
            need the separate Management company grant (Settings &rarr; Team &rarr; Access).
          </p>
          <p className="text-muted-foreground mb-2">
            <strong>Its chart of accounts is its own.</strong> Cash, receivables, prepaid and fixed
            assets, payables, payroll liabilities, deferred fee revenue, members&rsquo; capital and
            draws, fee and reimbursement income, and an operating expense structure that begins with
            four separate compensation accounts &mdash; salaries, payroll taxes, benefits, and bonus.
            They are kept apart because &ldquo;what does a head cost us&rdquo; and &ldquo;what did we
            pay out on last year&rsquo;s performance&rdquo; are different questions, and once they are
            booked together neither can be answered from the ledger again.
          </p>
          <p className="text-muted-foreground mb-2">
            <strong>The dashboard</strong> answers the four questions a firm asks about its own
            operating entity: how much cash there is and how long it lasts (burn excludes depreciation,
            which is not money leaving the building); what came in and went out{' '}
            <strong>by quarter</strong>, with the empty quarters drawn rather than skipped, because a
            fee that never arrived should look like a hole and not a flat line; where the money goes,
            ranked by account; and who owes whom.
          </p>
          <p className="text-muted-foreground mb-2">
            <strong>Intercompany.</strong> Recording a charge &mdash; a management fee, an expense
            reimbursement, an allocated cost, an advance &mdash; posts <em>both sides</em> in one
            action: the receivable and the fee income on the management company, the expense and the
            payable on the fund, linked so the two can be reconciled. Settlement is a separate step,
            because the cash usually moves in a different quarter from the charge. Balances are shown
            per counterparty with due-from and due-to kept apart rather than netted, and they are read
            from the ledger rather than summed from the register &mdash; so a correcting journal entry
            is reflected without anyone having to amend a record as well. The same charges can be recorded from
            the fund side, on a fund&rsquo;s Admin page.
          </p>
          <p className="text-muted-foreground mb-2">
            <strong>The books themselves are the same tools a fund uses</strong>, scoped to this
            entity: the journal, the bank feed, financial statements, the period close, and the
            QuickBooks general-ledger import. The import&rsquo;s account mapping knows the
            management-company vocabulary, so payroll, benefits, occupancy and technology accounts
            arrive already matched rather than needing a dropdown each.
          </p>
          <p className="text-muted-foreground">
            <strong>Access is granted separately.</strong> A management company&rsquo;s ledger carries
            salaries, bonuses and partner draws, and none of that appears anywhere in a fund&rsquo;s
            books &mdash; the fund sees one number, the fee it pays. So Management company is its own
            access grant, it starts at <em>no access</em> for everyone, and granting someone fund
            accounting does not hand them the partners&rsquo; compensation. The rule is enforced by the
            entity rather than the page: an accounting request for a management company is refused
            whatever the caller&rsquo;s accounting grant says.
          </p>
        </div>

        <div id="checklists">
          <h2 className="text-base font-medium mb-2 flex items-center gap-2">
            <ListChecks className="h-4 w-4 text-muted-foreground" />
            Checklists
          </h2>
          <p className="text-muted-foreground mb-2">
            Checklists are the fund&rsquo;s own controls for a period close, a capital call, a distribution, a quarter&rsquo;s LP
            statements and an LP letter. An admin writes the templates in <strong>Settings &rarr; Checklists</strong>, starting from a
            generic one per type: each item states the control, the evidence that proves it, how to complete it, an optional
            automatic check (period closed, no draft entries, statement review signed off, call posted, letter final and so on) and
            whether it is required before approval. Templates are versioned; a checklist keeps the version it started with.
          </p>
          <p className="text-muted-foreground">
            A checklist shows on the record it is for: a call or distribution on Capital accounts, a close on the periods page, a
            quarter&rsquo;s statements in Statement review, a letter in its editor. Each tick, note and review records who did it and
            from where (the app, an assistant, the API or an automatic check). Whoever worked the items can&rsquo;t approve while someone
            else in the fund could, required items block approval, and an assistant marks an item done only with evidence or a passing
            check.
          </p>
        </div>

        <div id="letters">
          <h2 className="text-base font-medium mb-2 flex items-center gap-2">
            <FileText className="h-4 w-4 text-muted-foreground" />
            Letters
          </h2>
          <p className="text-muted-foreground mb-2">
            Letters drafts each entity&rsquo;s quarterly or year-end letter to its limited partners from the fund&rsquo;s own
            records: the performance report, each company&rsquo;s reported metrics and updates, investment activity, subsequent
            events and the team&rsquo;s notes. Click <strong>New letter</strong>, pick the year, quarter and entity, and add any
            guidance; the fund&rsquo;s AI writes the letter in sections, in the fund&rsquo;s order.
          </p>
          <p className="text-muted-foreground mb-2">
            <strong>The fund&rsquo;s own voice.</strong> <em>Voice &rarr; Learn from past letters</em> takes up to 12 past letters or
            memos (.docx or .pdf) and writes the fund&rsquo;s <strong>structure</strong> (sections, headings, repeated paragraphs, tables,
            signatories), <strong>voice</strong> and <strong>examples</strong>. Edit them, add <strong>house rules</strong> (standing
            instructions for every letter), and choose <em>Use as fund voice</em>; every letter, and an assistant writing one over the
            connector, then follows it. Each entity also has a <strong>letter profile</strong> of the facts its letters repeat: legal
            and short names, signatories, company display and former names, standing footnotes and fixed paragraphs.
          </p>
          <p className="text-muted-foreground mb-2">
            <strong>One letter page.</strong> Edit each section in place or rewrite it with a prompt. Beside the chosen section you
            see what it was written from and what the review found: figures not in the sources, unlabelled performance, unstated
            write-offs or down rounds, investor names, words the house rules ban, text copied from the last letter. Add partner notes
            and source documents to the brief; they are never shown to investors, and neither is the draft&rsquo;s
            &ldquo;Missing information&rdquo; list. Gross figures come from the performance report and net TVPI, DPI and IRR as
            the administrator reports them; a missing figure is listed, never worked out.
          </p>
          <p className="text-muted-foreground mb-2">
            <strong>Reconciled, then verified.</strong> The <strong>Reconciliation</strong> panel checks the quarter&rsquo;s figures
            before a letter is drafted: the outside ledger against the books, calls and distributions three ways, marks against their
            documents, the portfolio against the books, token prices, the roll-forward from the last final letter, and the
            administrator&rsquo;s review. A break that is right is explained once. When nothing is open the figures are frozen, and the
            draft is written from that set; a later change in the quarter marks it stale. The <strong>Verification</strong> panel checks
            the letter&rsquo;s text against the frozen figures: every number, every table total, and the narrative (no investor named,
            values off a quarter-end statement disclosed, claims sourced). Both are advisory by default and show as review flags; a
            vehicle can make them <strong>Required</strong>, and then a letter can&rsquo;t be marked final until they pass.
          </p>
          <p className="text-muted-foreground mb-2">
            <strong>Charts.</strong> On a draft, the Charts panel draws fund-performance charts from the entity&rsquo;s portfolio as of
            the quarter (value against cost, multiple by company, invested and realized, paid-in and distributed), or takes your own
            images, placed after a section with a caption. A chart is kept as it was added, so it doesn&rsquo;t change if the books do.
          </p>
          <p className="text-muted-foreground">
            <strong>Export and back.</strong> Download the letter as Word (with real styles, the letterhead logo and charts), PDF,
            Markdown or JSON, or export it to Google Docs. A draft the partners edited comes back from the Word file or the Google Doc,
            compared section by section before it replaces the draft. A letter that was sent outside the app can be imported as final,
            so the next letter knows what was said last. With the LP portal on, <strong>Share with LPs</strong> publishes it to the
            portal.
          </p>
        </div>

        <div id="lps">
          <h2 className="text-base font-medium mb-2 flex items-center gap-2">
            <Crown className="h-4 w-4 text-muted-foreground" />
            LPs
          </h2>
          <p className="text-muted-foreground mb-2">
            <strong>LPs</strong> rolls every LP across every vehicle up to the investor, live as of any date: commitment, paid-in, distributions, NAV, DPI, TVPI and IRR, with charts, search and a vehicle filter. Export to Excel, group or rename investors, and set the report header and footer from its Settings button. An investor can carry an <strong>alternate name</strong> (a former name or the name people use), which search and the assistant find; reports still print the investor&rsquo;s name.
          </p>
          <p className="text-muted-foreground mb-2">
            <strong>Report cards</strong> print each investor&rsquo;s summary across vehicles, including their positions in connected funds. Each card is dated <em>As of</em> the latest date that investor&rsquo;s own figures run through. Investors grouped under a parent get one card under the parent&rsquo;s name, on screen, in bulk and from the assistant. On the report cards page, pick the investors and choose <strong>Combined PDF</strong> for one PDF of all of them, or <strong>Individual PDFs</strong> for a ZIP with one PDF each, built from the same figures as the cards on screen. Anyone with read access to LP capital can export them. From Claude or ChatGPT, ask for one investor&rsquo;s card (optionally as of a past date) or a batch, and you get a download link. Report cards always use fair value.
          </p>
          <p className="text-muted-foreground mb-2">
            <strong>Capital statements</strong> can be issued on three bases: <strong>Fair value</strong> (the default), <strong>Book basis</strong> (leaves out unrealized gains) or <strong>Capital Only</strong> (leaves out realized and unrealized gains, so contributions, distributions, fees, expenses and income). Each vehicle has a default basis, the statement page has a toggle, and the statement prints its basis. Partners whose capital comes from an administrator&rsquo;s snapshot stay on fair value, since a snapshot has no cost detail.
          </p>
          <p className="text-muted-foreground mb-2">
            <strong>Administrator-reported vehicles.</strong> A vehicle can report its fund administrator&rsquo;s figures instead of the app&rsquo;s books. Its LP capital page has an <strong>Administrator figures</strong> panel: pull a quarter&rsquo;s figures from the administrator (Carta is built in, or another administrator&rsquo;s MCP server, or a CSV), check every partner is matched, and save. Its report cards then show each partner&rsquo;s figures and the fund&rsquo;s net IRR, TVPI and DPI exactly as the administrator states them. A member of your GP or associate entity is looked through to their share using the administrator&rsquo;s row.
          </p>
          <p className="text-muted-foreground mb-2">
            <strong>Capital accounts</strong> keeps each vehicle&rsquo;s administrator statements as dated positions you paste or type, with history and inline editing. Sharing with LPs freezes a snapshot of the figures.
          </p>
          <p className="text-muted-foreground mb-2">
            <strong>Documents</strong> manages the portal side: invite LPs and their authorized users (one at a time or from a pasted sheet), the onboarding checklist with LP uploads to review, shared documents, and messages. <strong>Preview portal</strong> shows the portal as an LP sees it, and <strong>Activity</strong> shows who logged in, viewed or downloaded.
          </p>
          <p className="text-muted-foreground mb-2">
            <strong>Emails to LPs</strong> (announcements, statements, letters, documents and notices) reach every investor, with a
            portal account or not: without one, they go to the contact email on the record with the file attached. Every review step
            has <strong>Send a test to me</strong>, which sends the exact email once to your own address and publishes nothing.
          </p>
          <p className="text-muted-foreground">
            These are separate switches under LP Reporting: LPs, LP Capital Accounts, LP Documents and Sharing, and LP Activity Log.
          </p>
        </div>

        <div id="lp-portal" className="pl-4 border-l-2 border-border">
          <h3 className="text-base font-medium mb-2 flex items-center gap-2">
            <Globe className="h-3.5 w-3.5 text-muted-foreground" />
            LP portal
          </h3>
          <p className="text-muted-foreground">
            Your LPs sign in to their own portal, separate from the app: an overview of their positions, notices for capital calls and distributions (with a &ldquo;We&rsquo;ve wired&rdquo; form), letters, documents, onboarding, a way to contact you, and their settings. Each LP sees only their own entities.
          </p>
          <p className="text-muted-foreground mt-2">
            The <strong>Activity</strong> tab lists each of the investor&rsquo;s own capital movements &mdash; capital calls, distributions, reinvested distributions and transfers &mdash; newest first, filterable by kind and vehicle, with a CSV download; a call or distribution made in the app links to its notice. The overview can show <strong>IRR</strong> when the fund turns it on (Settings &rarr; LP Reporting &rarr; LP portal); it stays blank until a partner has held for three months. An LP can also <strong>ask for a change</strong> to their record, or for read-only access for an advisor, which waits for the fund&rsquo;s approval on the LP pages. <strong>Preview portal</strong> shows all of it as an investor sees it.
          </p>
        </div>

        <div id="compliance">
          <h2 className="text-base font-medium mb-2 flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-muted-foreground" />
            Compliance
          </h2>
          <p className="text-muted-foreground mb-2">
            Compliance helps fund managers stay on top of regulatory filings, tax deadlines, internal
            compliance requirements, and fund reporting obligations. It provides a calendar-based view
            of everything due throughout the year, tailored to your fund&apos;s specific profile and
            registration status.
          </p>
          <p className="text-muted-foreground mb-2">
            Start by completing a short <strong>compliance profile</strong> questionnaire about your fund &mdash; registration status, AUM
            range, fund structure, Reg D exemption type, state presence, and a few other details. The
            system uses your answers to automatically determine which compliance items apply, which need
            further review, and which you can safely dismiss. If your fund profile changes, update the
            questionnaire and the calendar adjusts accordingly.
          </p>
          <p className="text-muted-foreground mb-2">
            All applicable items appear in a <strong>monthly calendar</strong> organized by deadline. Items are color-coded
            by category &mdash; SEC filings in amber, tax filings in green, internal compliance in blue,
            fund reporting in purple, state compliance in rose, CFTC in orange, and AML/FinCEN in red.
            Quarterly items like partnership expense reviews and access person disclosures appear in each
            quarter independently, so you can track and dismiss them separately. Items can be per vehicle, and
            you see those for your entities; other years are a click away, and upcoming filings appear in the
            operational-reminders digest.
          </p>
          <p className="text-muted-foreground mb-2">
            When you finish a filing, mark it <strong>complete</strong> (with an optional note and filing link), or
            <strong> dismiss</strong> it if it doesn&apos;t apply; filter by Active, Completed, Dismissed or All. The
            page has Calendar, All Items, Fund Profile and Filing Links tabs. The <strong>all items</strong> view provides a comprehensive list of every compliance
            item organized by category, with each item showing its frequency, deadline, applicability,
            filing system, and any relevant notes or alerts.
          </p>
          <p className="text-muted-foreground mb-2">
            The system ships with a curated registry of compliance items covering SEC filings
            (Form ADV, Form PF, Form 13F, Schedule 13G, Form 13H, Form N-PX), securities offerings
            (Form D, Blue Sky), CFTC exemptions, California diversity reporting, tax filings (Form 1065,
            K-1s, Form 7004), internal compliance (access person disclosures, annual compliance review,
            privacy notice), AML/FinCEN requirements, fund reporting (quarterly financials, valuations),
            and partnership expense allocation.
          </p>

          <p className="text-muted-foreground mb-2">
            Save links to filing portals, regulatory accounts, and reference documents alongside your
            compliance items. Each link can optionally be associated with a specific compliance item,
            and associated links appear on that item&apos;s detail card for quick access during filing
            season. Links are editable after entry &mdash; hover over any link and click the pencil
            icon to update the title, URL, description, or associated compliance item.
          </p>
        </div>

        <div id="usage">
          <h2 className="text-base font-medium mb-2 flex items-center gap-2">
            <Users className="h-4 w-4 text-muted-foreground" />
            Usage
          </h2>
          <p className="text-muted-foreground mb-2">
            <strong>AI Usage</strong> is an admin-only page that shows how your fund is consuming AI tokens and how team members are using the platform.
          </p>
          <p className="text-muted-foreground mb-2">
            The top section shows <strong>AI token usage</strong> by provider (Anthropic, OpenAI and/or OpenRouter), with month-to-date input tokens, output tokens and estimated cost. A daily table breaks usage down by provider and model, and a monthly summary shows totals by month.
          </p>
          <p className="text-muted-foreground">
            The bottom section shows <strong>team activity</strong> for the month: sign-ins, books changes, companies, imports and other actions per team member, and a recent activity feed with a <strong>Source</strong> filter for the web app, MCP (Claude and ChatGPT) or the API. Ledger, close and LP changes from the audit trail appear in the feed, and a connection from an assistant or script counts as a sign-in once a day. Reads are not logged. Activity logging can be turned off in Settings &rarr; Usage tracking.
          </p>
        </div>

        <div id="audit">
          <h2 className="text-base font-medium mb-2 flex items-center gap-2">
            <Archive className="h-4 w-4 text-muted-foreground" />
            Audit
          </h2>
          <p className="text-muted-foreground mb-2">
            <strong>Audit</strong> is an automatic log of what outside firms &mdash; a fund administrator, tax preparer, auditor or
            compliance vendor on an engagement &mdash; did in the fund. While it is on, every change their people make through the web
            app, Claude or ChatGPT (MCP) or the API is logged, with each day they connected over MCP or the API. It is grouped by firm
            and kept after the engagement ends, and it is kept even if the fund has switched usage tracking off. An outside person can
            still file a note from their assistant with <code className="font-mono text-xs">file_to_record</code>, which shows in
            their firm&rsquo;s log.
          </p>
          <p className="text-muted-foreground">
            Audit is off by default. An admin turns it on in Settings &rarr; Portfolio Reporting, as <strong>Members</strong> or
            <strong> Admins only</strong>, like any other feature. With Members, each person&rsquo;s Audit row in the access grid
            decides whether they see it, and someone on an engagement sees only their own firm&rsquo;s log. It sits below Usage in the
            sidebar; old links to Records open Audit.
          </p>
        </div>

        <div id="analyst">
          <h2 className="text-base font-medium mb-2 flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-muted-foreground" />
            Analyst
          </h2>
          <p className="text-muted-foreground mb-2">
            The Analyst is an interactive chat interface available on every page. Powered by AI, it acts as a senior
            venture capital analyst with full access to your portfolio data, answering questions, surfacing
            insights, and helping you prepare for board meetings and investment committee discussions.
          </p>
          <p className="text-muted-foreground mb-2">
            On a <strong>company page</strong>, the Analyst has access to that company&apos;s reported metrics,
            email content, uploaded documents, previous AI summaries, investment transaction history, portfolio
            peer comparisons, and your team&apos;s internal discussion notes. You can ask it to analyze
            performance trends, compare the company to peers, identify risks, draft or refine summaries,
            interpret financial data from reports, or answer any question about the company&apos;s data.
          </p>
          <p className="text-muted-foreground mb-2">
            Elsewhere it is scoped to the section you&rsquo;re in &mdash; portfolio, deals, diligence, LPs, or an
            entity&rsquo;s books &mdash; and only to the entities you can see; on Start it covers all of them. Use it to
            compare companies, get portfolio-level insights, or ask about cross-portfolio trends and themes.
          </p>
          <p className="text-muted-foreground mb-2">
            Your <strong>chat history</strong> is persistent and saved to your account in the database. You can close the panel,
            navigate to other pages, or close the browser entirely &mdash; when you return, click the clock icon to
            open your conversation history and resume any previous thread. Conversations are scoped by context:
            company-specific chats stay with that company, and portfolio-wide chats have their own history.
          </p>
          <p className="text-muted-foreground mb-2">
            The Analyst has <strong>conversation memory</strong> that gives it continuity across sessions. When you
            start a new conversation, the system automatically summarizes your recent past conversations
            in the same context and injects those summaries into the AI&apos;s prompt. This means the
            Analyst remembers what you&apos;ve discussed before &mdash; key questions, conclusions, and
            concerns &mdash; without you needing to repeat context.
          </p>
          <p className="text-muted-foreground mb-2">
            The Analyst also incorporates your <strong>team notes</strong> into its analysis. Notes posted on a company page
            are included when chatting about that company, and portfolio-wide notes are included in fund-level
            conversations. This means the AI is aware of your team&apos;s observations, follow-up items, and
            qualitative context alongside the quantitative data.
          </p>
          <p className="text-muted-foreground mb-2">
            Use the header controls to manage conversations: the <strong>clock icon</strong> opens your
            conversation history, the <strong>plus icon</strong> starts a new conversation, and you can
            delete old conversations from the history list. Pick a model from any configured provider (or
            Auto) and, where the model supports it, an effort level. The pencil under a question edits it in place (Enter sends
            it and replaces the answer below and everything after; Esc cancels), and the retry button asks it again from that
            point.
          </p>
          <p className="text-muted-foreground mb-2">
            The Analyst can also save its responses directly as company summaries using the &ldquo;Save
            as Summary&rdquo; button that appears below each response on company pages. This lets you
            use the chat to iteratively refine a summary and then commit it to the company&apos;s record
            with one click.
          </p>
          <p className="text-muted-foreground">
            <strong>Attach a document</strong> (PDF, Word, Excel, Markdown, CSV or text) to ask about it; in an
            entity&rsquo;s books the Analyst drafts the journal entry from a capital-call notice, invoice or wire,
            saved as a draft for you to review. Changes it proposes elsewhere &mdash; metric updates, investments,
            capital calls &mdash; appear as Approve/Reject cards in the panel, which also lists any still waiting from earlier conversations. On Forecast, <em>Draft with
            AI</em> opens it with the entity&rsquo;s history.
          </p>
        </div>

        <div id="ai-assistants">
          <h2 className="text-base font-medium mb-2 flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-muted-foreground" />
            Claude &amp; ChatGPT
          </h2>
          <p className="text-muted-foreground mb-2">
            Use your fund from Claude or ChatGPT: ask questions, and open live portfolio, company, financial
            statement and LP dashboards inside the conversation &mdash; signed in as you, seeing only what you
            can see. An admin first switches on <strong>Settings &rarr; Agent access</strong>; then each member
            finds their connection under <strong>Settings &rarr; API and MCP</strong>.
          </p>
          <div className="pl-4 border-l-2 border-border mb-2">
            <h3 className="font-medium mb-1">Claude</h3>
            <ol className="list-decimal pl-5 text-muted-foreground space-y-1">
              <li>In Settings &rarr; API and MCP, download <strong>Plugin for Claude</strong>.</li>
              <li>In Claude, open <strong>Customize &rarr; Plugins &rarr; Add &rarr; Upload plugin</strong> and choose the file.</li>
              <li>Open the plugin&rsquo;s <strong>Connectors</strong> tab, choose <strong>Connect</strong>, sign in to your fund and approve.</li>
            </ol>
            <p className="text-muted-foreground mt-1">
              Claude Code, Codex, Cursor, VS Code and other agents: Settings &rarr; API and MCP lists the
              command for each with your MCP URL filled in, for example{' '}
              <code className="font-mono text-xs">claude mcp add --transport http portfolio &lt;MCP URL&gt;</code>.
              Sign in when prompted, or use an API key from the same page.
            </p>
          </div>
          <div className="pl-4 border-l-2 border-border mb-2">
            <h3 className="font-medium mb-1">ChatGPT</h3>
            <ol className="list-decimal pl-5 text-muted-foreground space-y-1">
              <li>Copy the <strong>MCP URL</strong> from Settings &rarr; API and MCP.</li>
              <li>In ChatGPT, open <strong>Plugins</strong>, choose <strong>+</strong>, then <strong>Add custom MCP server</strong>; paste the URL, upload the icon from Settings &rarr; API and MCP, and create it as a plugin.</li>
              <li>Connect, sign in to your fund and approve.</li>
            </ol>
            <p className="text-muted-foreground mt-1">
              For the skills in the ChatGPT desktop app or Codex, download <strong>Plugin for ChatGPT</strong>,
              unzip it into <code className="font-mono text-xs">~/.agents/plugins/</code>, list it in 
              <code className="font-mono text-xs">~/.agents/plugins/marketplace.json</code> and restart the app
              (DOCS.md has the exact entry).
            </p>
          </div>
          <div className="pl-4 border-l-2 border-border mb-2">
            <h3 className="font-medium mb-1">Getting started</h3>
            <p className="text-muted-foreground mb-2">
              Once connected, ask <strong>&ldquo;What can you do?&rdquo;</strong>. That opens your <strong>home
              dashboard</strong>: tiles for the dashboards your access allows (the portfolio, statements per
              entity, LP capital), the dashboards you and your colleagues saved, and questions for each area
              you can see &mdash; click one and it is asked for you. For a how-to question (&ldquo;how do I build a view?&rdquo;,
              &ldquo;how do approvals work?&rdquo;, &ldquo;can I export this as a PDF?&rdquo;) the assistant answers from the
              connector&rsquo;s own help, limited to what your access covers, and lists your saved views and dashboards.
            </p>
            <p className="text-muted-foreground mb-2">
              <strong>Prompts</strong> are ready-made requests in your assistant&rsquo;s prompt menu (in Claude, the
              + menu; in Claude Code, type /): <em>Get started</em>, <em>Portfolio review</em>, <em>Company
              check-in</em>, <em>Quarter-end review</em>, <em>LP capital status</em>, <em>Draft a forecast</em> and{' '}
              <em>Budget variance</em> &mdash; only those your access covers. Pick one, fill in the company or
              fund, and send. Ask for an LP&rsquo;s capital account statement or an investor&rsquo;s report card as a
              PDF and the assistant gives you a download link that works for an hour, for you only.
            </p>
            <ul className="list-disc pl-5 text-muted-foreground space-y-1">
              {AREAS.map(a => (
                <li key={a.key}><strong>{a.label}</strong> &mdash; &ldquo;{a.questions[0]}&rdquo; &middot; &ldquo;{a.questions[1]}&rdquo;</li>
              ))}
            </ul>
          </div>
          <p className="text-muted-foreground">
            The plugin is built for your own deployment&rsquo;s address and contains no key and no data. You
            choose read, or read and change, when you approve; revoking it or switching Agent access off
            stops it at once. Ask the assistant to <em>save this dashboard</em> to reopen it later, in either
            assistant, always on current figures.
          </p>
          <div className="pl-4 border-l-2 border-border mt-2">
            <h3 className="font-medium mb-1">What the assistants can show</h3>
            <ul className="list-disc pl-5 text-muted-foreground space-y-1">
              <li><strong>Portfolio</strong> &mdash; pick an entity, switch between current holdings and all companies, and chart by fair value or by gross multiple.</li>
              <li><strong>Capital calls</strong> &mdash; &ldquo;who still owes us on the latest call?&rdquo; shows each LP as paid, partly paid, says wired (their word from the portal, not yet received), unpaid or overdue, with the fund&rsquo;s other calls to switch between.</li>
              <li><strong>LP documents</strong> &mdash; ask for an LP&rsquo;s capital account statement or an investor&rsquo;s report card as a PDF; the link works for an hour, only for you, and checks your access again when opened.</li>
              <li><strong>Views</strong> &mdash; ask for a view (&ldquo;NAV, unfunded and the largest positions by vehicle&rdquo;) or a starter view, see it previewed in the chat, save it to Views, and export it as PDF or Excel.</li>
              <li><strong>Report cards</strong> &mdash; one investor&rsquo;s card, optionally as of a past date, or a ZIP of cards for several investors or all you can see.</li>
              <li><strong>The books</strong> &mdash; post and unpost entries, correct a draft&rsquo;s lines, date, memo or partners with <em>edit draft entry</em>, then post it again; reading the statements as of any date.</li>
              <li><strong>Monitoring</strong> &mdash; your daily or weekly digest on request, company news, unusual values, valuation support and its pack, metric completeness and company contacts.</li>
              <li><strong>Checklists and wallets</strong> &mdash; start and work a checklist with evidence, and sync, classify, post and price wallet accounts.</li>
              <li><strong>Audit</strong> &mdash; read the outside firms&rsquo; activity log, and, for someone on an engagement, file a note to their firm&rsquo;s log.</li>
              <li><strong>Carried interest</strong> &mdash; the fund&rsquo;s carry is shown to anyone who can see LP capital; what each carry recipient personally earns needs GP economics access.</li>
            </ul>
          </div>
          <div className="pl-4 border-l-2 border-border mt-2">
            <h3 className="font-medium mb-1">Using it day to day</h3>
            <ul className="list-disc pl-5 text-muted-foreground space-y-1">
              <li><strong>Changes wait for you.</strong> A change the assistant makes comes back staged: it tells you what would change and asks. Say yes in the chat, or decide it on the Approvals page. Drafts and previews run at once; anything that goes out to LPs, and capital calls, always wait for a person. With an API key a change runs at once, apart from those.</li>
              <li><strong>Admin-only changes</strong> (issuing calls and distributions, reversing posted entries, reopening periods, finalizing K-1s) can still be proposed from a chat by a member; they wait for an admin.</li>
              <li><strong>More than one fund.</strong> If you linked sign-ins for several funds, ask the assistant which fund is active and to switch. Every result names its fund, and a change naming the wrong fund is refused.</li>
              <li><strong>Your assistant&rsquo;s model or the fund&rsquo;s.</strong> With a fund AI key, work like the memo agent, a company summary or a letter draft runs on the key. Ask the assistant to do it itself instead and it spends nothing on the key; without a key, that is how it always works.</li>
              <li><strong>Limits.</strong> 300 reads or 60 changes a minute per fund. Download links last an hour. Long work (the memo agent, a close over many months) runs as a job you can ask about later.</li>
              <li><strong>A tool &ldquo;doesn&rsquo;t exist&rdquo;?</strong> The assistant fetched its tool list when the conversation began. Ask it to search its tools, or start a new conversation. If it&rsquo;s still missing, your access or the fund&rsquo;s switches don&rsquo;t include that area.</li>
            </ul>
            <p className="text-muted-foreground mt-1">
              The full guide is{' '}
              <a href="https://github.com/tdavidson/portfolio/blob/main/MCP.md" target="_blank" rel="noopener noreferrer" className="underline underline-offset-4 hover:text-foreground">MCP.md</a>
              , and every tool, with whether it changes anything and what happens when a chat calls it, is listed in{' '}
              <a href="https://github.com/tdavidson/portfolio/blob/main/MCP-TOOLS.md" target="_blank" rel="noopener noreferrer" className="underline underline-offset-4 hover:text-foreground">MCP-TOOLS.md</a>.
            </p>
          </div>
          <p className="text-muted-foreground mt-2">
            <strong>The connector&rsquo;s icon.</strong> ChatGPT uses the icon you upload when adding the server (download it from Settings &rarr; API and MCP). Claude currently shows a generic icon for every custom connector; the server already declares your fund&rsquo;s icon for when it reads it.
          </p>
        </div>

        <div id="file-handling">
          <h2 className="text-base font-medium mb-2 flex items-center gap-2">
            <Shield className="h-4 w-4 text-muted-foreground" />
            File Handling &amp; Security
          </h2>
          <p className="text-muted-foreground mb-2">
            The platform accepts PDF, Word (.doc/.docx), PowerPoint (.ppt/.pptx), Excel (.xls/.xlsx), CSV and
            JPEG/PNG images. Files can be uploaded through the Import page, attached to
            inbound emails, or uploaded directly to a company&apos;s documents section.
          </p>
          <p className="text-muted-foreground mb-2">
            Individual file uploads are limited to <strong>20 MB per file</strong>, for both manual uploads and
            email attachments; files over 10 MB keep their extracted text only. Diligence data rooms accept files
            up to 100 MB. For larger files (such as high-resolution board
            decks or extensive spreadsheets), consider splitting them into smaller parts, compressing images,
            or exporting to a more compact format before uploading. The AI processing pipeline works best
            with focused, well-structured documents rather than very large omnibus files.
          </p>
          <p className="text-muted-foreground mb-2">
            The system extracts <strong>text content</strong> from uploaded files to make
            them available to the AI for analysis and metric extraction. PDFs and Office documents have
            their text extracted server-side. Images are processed using the AI&apos;s <strong>vision capabilities</strong> to
            read charts, tables, and text directly from screenshots or photos of reports, and images and scanned PDF
            pages in company updates are queued for OCR so their text is searchable.
          </p>
          <p className="text-muted-foreground mb-2">
            Every upload is <strong>checked before it is stored</strong>: blocked file types, executable content,
            files whose contents don&apos;t match their type, and archive bombs are rejected. This is not a full
            antivirus, so if your policy requires one, add scanning at the storage provider (Supabase Storage or
            Google Drive) as well.
          </p>
          <p className="text-muted-foreground mb-2">
            When <strong>file storage</strong> is configured (Google Drive),
            email attachments and uploaded documents are automatically organized into company-specific
            folders. This provides a backup of all source materials alongside the extracted data. Files
            stored in Supabase Storage are accessible through the platform&apos;s UI; files in Google
            Drive can also be accessed directly through that service.
          </p>
          <p className="text-muted-foreground">
            Uploaded files and their extracted content are only accessible to members of your fund.
            <strong>Row-level security</strong> limits each user to their fund and, within it, to the entities they&rsquo;ve
            been granted, storage included. File content sent to AI providers (Anthropic, OpenAI or OpenRouter) for processing is subject to those
            providers&apos; <strong>data handling policies</strong> &mdash; refer to their documentation for details on
            data retention and usage.
          </p>
        </div>

        <div id="updates">
          <h2 className="text-base font-medium mb-2 flex items-center gap-2">
            <ArrowDownCircle className="h-4 w-4 text-muted-foreground" />
            Version updates
          </h2>
          <p className="text-muted-foreground mb-2">
            The platform includes a built-in update checker that compares your installed version against
            the latest release on GitHub. When a newer version is available, admins will see an{' '}
            <strong className="text-foreground">Updates</strong> link in the sidebar with an indicator dot.
          </p>
          <p className="text-muted-foreground mb-2">
            The Updates page shows your current version, the latest available version, release notes, and
            a link to the GitHub release. The check runs automatically and is cached for one hour, so
            it does not slow down normal usage.
          </p>
          <p className="text-muted-foreground">
            Each installation has a unique <strong className="text-foreground">Installation ID</strong> &mdash;
            a UUID generated automatically in your database. This ID is specific to your deployment and is
            shown at the bottom of the Updates page, and is sent to GitHub with the version check. Only admins
            can see the Updates page; non-admin users are not shown the update indicator. (Not to be confused with
            Portfolio &rarr; Updates, which is company updates.)
          </p>
        </div>

        <div id="sidebar">
          <h2 className="text-base font-medium mb-2 flex items-center gap-2">
            <Monitor className="h-4 w-4 text-muted-foreground" />
            <PanelLeftClose className="h-4 w-4 text-muted-foreground" />
            Navigation &amp; theme
          </h2>
          <p className="text-muted-foreground mb-2">
            The sidebar follows the products: Review and Approvals (while something is waiting for you), Start, Getting started (admins, until setup is finished), Inbound, Deals, Diligence (Inbox, Analytics), Portfolio (Import, Investments, Wallets, Valuation support, Asks, Interactions, Updates, Letters, Notes, Compliance), Views, LPs (Capital accounts, Documents, Preview portal, Activity), Financials, Usage, Audit, Settings and Support &mdash; only the sections you can see. A lock marks admin-only items, and admins see an Updates link when a new version is out.
          </p>
          <p className="text-muted-foreground mb-2">
            On a computer, Settings &rarr; Layout moves the navigation into a fixed full-height sidebar or a top menu instead. At the bottom, the theme toggle cycles between System, Light and Dark; System follows your operating system&apos;s preference. The <strong>Hide sidebar</strong> button collapses it to an icon strip for more room.
          </p>
          <p className="text-muted-foreground">
            On a phone, a tab bar at the bottom holds four sections plus <strong>More</strong> for everything else; a dot on More means something is waiting. Install the app from the browser&rsquo;s Share or Install menu to use it full-screen.
          </p>
        </div>
        </div>

        {/* Sticky sidebar TOC, desktop only */}
        <nav className="hidden xl:block w-44 shrink-0 text-sm">
          <div className="sticky top-8">
            <h2 className="text-[12px] font-medium text-muted-foreground uppercase tracking-wider mb-3">On this page</h2>
            {tocLinks}
          </div>
        </nav>
      </div>
    </div>
    <AnalystPanel />
    </div>
    </div>
  )
}
