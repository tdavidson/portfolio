# Portfolio monitoring

Status: spec. Built in this order, one pull request each: unusual values and extraction rules,
metric requests, valuation support, company news, weekly digest, mailbox reading.

Six additions that make the portfolio record fill itself in and tell the team what changed, without
anyone forwarding more mail. Each one is optional, follows the feature switches and the access grid,
and has the same tools over MCP as in the app.

## 1. Unusual values

A reported figure that is far from the company's last one is written as usual and also raised in the
Review queue, so a slip (thousands read as millions, a sign lost in a table, a quarter's figure read as
a year's) is caught before it reaches a letter or a report card. Nothing is held back: like a low
confidence value, the figure is on the company page at once, and the review is a second look.

**When a figure is unusual.** The pipeline compares each value it writes with the same metric's most
recent earlier period for the company. Only number and currency metrics with an earlier value are
checked; percentages are checked on the difference in points.

| Check | Raised when |
| --- | --- |
| Units | The ratio to the last value is within 5% of 1,000 or 1/1,000 |
| Jump | The ratio is 3 or more, or 1/3 or less, and both values are at least 1 in absolute size |
| Sign | The value changed sign (positive to negative or the reverse) |
| Points | A percentage moved by 50 points or more |

The review says which check fired and shows the earlier value and its period beside the new one.

**Resolving it.** Accept keeps the value (marked high confidence). Correct replaces it. Reject removes
the value this email wrote, unless someone has since edited it by hand.

**Turning it off.** `fund_settings.unusual_value_checks` (on by default) in Settings → Review. Values a
person types in are never checked.

**Extraction rules.** The extraction prompt gains defaults for the cases that most often differ between
companies, each noted on the value when applied: revenue is net of refunds and discounts when both are
given; headcount counts employees, not contractors, unless the metric says otherwise; cash is
unrestricted cash and equivalents; runway is in months, as of the reporting period's end.

## 2. Metric requests

Asks already sends a request to many companies, from a person's own mailbox if the fund wants, with
scheduled follow-ups that stop once a company reports. This adds who to ask, what is still owed, and a
view of who has sent what.

**Company contacts.** A company keeps contacts: name, email, title, and two flags, *primary* and
*reports metrics*. Requests go to every contact who reports metrics. Existing contact emails become
contacts that report metrics. The company's matching list for inbound mail stays the set of contact
emails, so sender matching works as before. Contacts can be pasted as a sheet (name, email, title)
from the company page or added over MCP.

**Follow-ups ask only for what is owed.** A follow-up lists the metrics the company has not reported for
the request's period. The `{missing_metrics}` placeholder writes that list; the default follow-up text
uses it. A company that has reported everything gets no follow-up.

**Replies in the same thread.** Sent from a connected mailbox, the request records the message and
thread ids, and each follow-up is sent as a reply in that thread, so the founder sees one conversation.
Through a transactional provider, follow-ups carry `In-Reply-To` and `References` headers instead.

**Completeness grid.** Asks gains a grid for a period: one row per company, one column per metric, each
cell received (with a link to the email it came from), flagged in review, or missing. Filter by entity,
stage or group. Selecting companies with gaps starts a request to just those companies.

**Over MCP.** `company_contacts` / `company_contacts_save`, and `metric_completeness` for the grid.

## 3. Valuation support

At a period end, an auditor asks for support behind each mark. Everything needed is already in the app,
in pieces: the mark and its basis, the company's latest financials and KPIs and the emails they came
from, the round documents, the holding's documents. Valuation support puts them together per holding.

**The page.** For an entity and a period end, one row per holding: fair value and cost, the mark's date
and basis, the latest financials received (date and source), the latest KPIs at or before the period
end (each linked to its source), the round documents on file, and flags:

- no financials or KPIs dated within six months of the period end,
- the mark is dated before the start of the period,
- a mark change with no document or note behind it,
- no round document for an investment.

**The pack.** One PDF (a cover, a summary table and a page per holding) plus the source documents, as a
zip, from the page or as a one-hour link from a chat.

**Asking for what's missing.** Flagged holdings can be sent a request in one step: Asks opens with those
companies selected and a message that names what is needed.

**Access.** Portfolio read, narrowed to the entities a person can see. Over MCP: `valuation_support`
and `valuation_support_pack`.

## 4. Company news

What a company announces between its own updates: funding, launches, customers, leadership changes,
hiring, recognition and anything that looks like risk.

**Turning it on.** A feature switch (`company_news`, off by default) under Portfolio. A company needs a
website (a new `companies.website` field) to be followed; companies can be left out one by one.

**How it is found.** The daily tick starts the news worker only when a fund has the switch on. Each run
takes the companies whose news is oldest (each company at most once a week, a bounded number per run)
and asks the fund's own AI provider, with web search, for dated items about the company from the last
weeks, each with its source address. The fund's monthly token cap for the feature stops the worker.
Items are stored once per address; nothing is stored without a source.

**Where it shows.** A News section on the company page, a "This week" panel on the Portfolio page (one
line per company, most important first), and to the Analyst, the LP letter brief and the weekly digest.
A person can dismiss an item for everyone.

**Data.** `company_news_items`: company, title, one-line summary, source address and publisher, the
date it was published, its topic, and when it was found. Read like the company it belongs to. Over MCP:
`company_news`.

## 5. Weekly digest

A Monday email to each member who asks for it, covering the week across the companies they can see:

- new company updates, with the headline figures,
- the largest KPI moves since the previous period,
- unusual values waiting in Review,
- notes from the team,
- company news (when it is on).

Opt in under Settings → Notifications. It goes out through the fund's system email provider, and the
tick starts it only on Mondays and only when someone has opted in. A member with nothing to report that
week gets no email.

## 6. Mailbox reading

Today mail reaches the fund when someone forwards it, BCCs the inbound address, or a founder writes to
it. Mailbox reading lets a member connect their own mailbox instead, and the app picks up the mail
exchanged with portfolio companies on its own. It is off by default, behind a feature switch
(`mailbox_reading`), and each member decides for their own mailbox.

**Connecting.** In Settings, a member signs in with Google or Microsoft 365, granting read access to
mail (`gmail.readonly`, or `Mail.Read` with `offline_access`), on the deployment's own OAuth client.
The refresh token is stored encrypted, as the sending connections are. Disconnecting revokes the token
and stops reading; the member can also delete the mail already taken from their mailbox.

**New mail arrives by push.** A mailbox is watched (a Pub/Sub topic for Gmail, a change subscription
for Microsoft Graph). Both expire after a few days, so the daily tick renews them; a missed
notification is caught up from the mailbox's history on the next one.

**Only portfolio mail is kept.** For each new message the app reads the headers first. It keeps the
message only when a sender or recipient is a company contact, is on a portfolio company's domain, or
is an authorized sender; anything else is never downloaded or stored. Kept mail goes into the same
pipeline as forwarded mail (metrics, company updates, interactions, deals, review), through an
adapter into the normalised inbound payload. A message that sits in two members' mailboxes is stored
once, by its Message-ID.

**Backfill.** On connecting, a member can take the last 1 to 24 months.

**Approval for read access.** Read access to Gmail is a restricted scope. A fund on Google Workspace
marks its OAuth client as Internal, which needs no verification or security assessment. A personal
Gmail account works only while the client is in testing, where Google expires the sign-in every seven
days. Microsoft 365 needs no review; many tenants require an administrator to consent once. DOCS
describes the setup for each.

**Visibility.** Mail from a member's mailbox is visible as inbound mail is today, including the
"Admins only" switch for Inbound. Over MCP: `mailbox_status`, `mailbox_disconnect` and
`mailbox_backfill`.

## Not in scope

Public job boards built from careers pages, tracking the outcome of introductions, chat-workspace
integrations, peer benchmarks, and reading social networks.
