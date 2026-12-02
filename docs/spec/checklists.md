# Checklists

Status: first version built (templates, checklists on five kinds of record, automatic checks, review,
checklist panels on record pages, MCP tools). K-1 packages are next.

`lib/checklists` holds the rules, `checklist_templates`, `checklists` and `checklist_items` hold the
data (`20261202120000_checklists.sql`, service role only), `/api/checklists` serves the app, and the
`checklist_*` tools serve assistants. Both doors call the same functions.

## What it is

A checklist is a fund's own list of controls for a recurring piece of fund operations. The fund writes
a template once for a kind of record. Each item states:

- **the control**: what has to be true,
- **the evidence**: what proves it,
- **how to complete it**: the steps, so a person and an assistant work it the same way,
- optionally an **automatic check** the app can run itself, and
- whether it is **required** before approval.

Starting a template on a record copies its current items onto a checklist. Saving the template makes a
new version; a checklist keeps the version it started from.

## Record types

| Record type | What it sits on | Area (read to see, write to work or review) |
| --- | --- | --- |
| `period_close` | A vehicle and a period end | Accounting |
| `capital_call` | A capital call | LP capital |
| `distribution` | A distribution | LP capital |
| `lp_statements` | A vehicle and a quarter end | LP capital (LP capital tracking switch) |
| `lp_letter` | An LP letter | LP relations (Letters switch) |

A checklist on an entity outside a member's scope is invisible to them. Templates for capital calls and
distributions can start on every new one (`auto_attach`); the call or distribution is never held up by it.

## Working items

An item is open, done, not applicable or flagged. Not applicable and flagged need a note. Every change
records who made it, when and through which door: the app (`web`), an assistant (`mcp`), a script (`api`)
or an automatic check (`automatic`).

An assistant or a script marks an item done only with evidence attached (what it checked, a figure and
its source, a link, a record id), or when the item's automatic check passes. A person in the app may tick
it directly.

Automatic checks run when a checklist starts and on request. A pass ticks the item. A failure records
why, and re-opens an item only a check had ticked; anything a person ticked stays as it is. The checks:
period closed, close approved, no draft entries on or before the period end, statement review clear,
statement review signed off, call issued, call lines positive, call posted, distribution declared,
distribution lines positive, distribution posted, distribution signed off, letter final.

## Review

A reviewer with write on the area approves, declines with a comment, or reopens an approved checklist with
a comment.

- Whoever completed an item cannot approve while another member with write on the area could. In a fund
  with nobody else, they may, and the checklist records that it was self-approved.
- Open or flagged items warn: approving needs `acknowledge_open`, and the number left open is recorded.
- A required item that is still open refuses approval.
- An API key never reviews. From a chat, `checklist_review` waits for the person's approval like any
  other change; ticks and starting a checklist run at once.

Every start, item change, check run, review and template save is written to the books' audit trail.

## Where it shows

- **On the record itself**: a call or distribution's card on the vehicle's capital accounts, a close in
  the periods page (in the close preview, and under a closed period), a quarter's statements in the
  statement review, and a letter in its editor. Each checklist opens there to be worked and reviewed, and
  a member who can work that area starts one from the fund's templates. A record page shows nothing until
  the fund has a template for that kind of record. A checklist's `link` is its record's page with
  `?checklist=<id>`, which opens it.
- **Settings → Checklist templates** (`/settings/checklists`): write, reorder and archive templates,
  starting from a generic one per record type. There is no sidebar entry.
- **MCP**: `checklist_templates`, `checklist_template_save`, `checklists`, `checklist_start`,
  `checklist_update_item`, `checklist_run_checks`, `checklist_review`, and `help` topic `checklists`.
- The in-app Analyst can read checklists and templates.

## Next

- K-1 packages as a record type.
- Outstanding checklists on the Status page and in what's due.
- Linking the existing sign-offs (close approval, distribution sign-off, statement review sign-off) to the
  checklist's review.
