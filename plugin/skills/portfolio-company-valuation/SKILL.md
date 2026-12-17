---
name: portfolio-company-valuation
description: Value one venture portfolio company at a quarter end with a full model (market multiples from public comps, a DCF, and a calibration to the last round) and a valuation memo, from data the user provides or a connector holds. Asks for the data it needs. Use when a fund has chosen to value a holding this quarter rather than hold it at the last round price.
metadata:
  version: "1.0.0"
---

# Portfolio company valuation

Value one portfolio company, for one fund, as of one quarter end. The result is two things a fund can hand to its auditor: a working model, with every formula live and every input sourced, and a memo that explains the method, the inputs and the conclusion. The fund's mark is the fund's share of the concluded equity value, allocated through the company's capital structure.

This skill is for the holdings a fund has decided, this quarter, to value rather than hold at the price of the last round. That choice is made quarter by quarter. A holding at the last round price this quarter can be valued next quarter, and the other way round.

The skill doesn't need any particular system. If the session has a fund accounting or portfolio monitoring connector (Hemrock Portfolio, the fund administrator's MCP, a data room), read what it holds first and ask only for the rest. If it has none, ask for everything as files or answers. Never fill a gap from memory or assumption without saying so and getting the person's agreement.

## Standing rules

- **Known or knowable at the valuation date.** Use only what was known or reasonably knowable at the quarter end. Later events go in the memo as subsequent events and never move the number, unless they confirm a condition that already existed at the date.
- **Fair value, consistently applied.** The standard is fair value under ASC 820 (or IFRS 13), read alongside the IPEV Valuation Guidelines and the fund's own valuation policy. The fund's policy wins where it is more specific. Use the same method as last quarter unless there's a reason to change, and if you change it, say why in the memo.
- **Calibrate.** The last round is the starting point, not the answer. Calibrate the model to it at the round date, then roll the calibrated inputs forward to the quarter end (see `references/methods.md`).
- **Every number traces.** Each input carries its source and as-of date. Each output is a formula in the model, not a number typed in. Public comps carry the data source and the pricing date.
- **No single input decides the mark.** Weigh the methods, then reconcile them. Explain the weighting.
- **The person approves the mark.** Propose a value and a range. Never record a mark in any system yourself unless the person tells you to, and then only the value they approved.

## Inputs

What you need is in `references/data-request.md`, split into what is required and what improves the answer. In short:

- The company: what it does, its stage, and its business model.
- Financials: historical results (at least the last four quarters, ideally three years), the current budget or forecast, cash and debt at the quarter end.
- Its KPIs that matter for its model (ARR and net retention for subscription software, GMV and take rate for a marketplace, gross margin for everything).
- The capital structure: every class of stock with shares, original issue price, liquidation preference and seniority, participation, conversion terms; options and warrants; SAFEs and notes. A cap table export and the latest charter are best.
- The last round: date, price per share, amount, lead, and whether it was arm's length. Any secondary sales, tender offers or term sheets since.
- The fund's position: share classes and counts, cost, and last quarter's mark with its method.
- The fund's valuation policy, if it has one, and last quarter's memo for this company.

## Workflow

1. **Confirm the scope.** Which fund, which company, which quarter end. If a connector works one fund at a time, switch to the right one and say so.
2. **Read what's on hand.** From the connectors: the company's reported figures and their dates, documents on file, the fund's position, cost and last mark. Note what each came from.
3. **Ask for the gaps, in one message.** List what is missing, required items first, and say what each one is for. If something required can't be had, say how you'll work around it (a narrower method, a wider range) and get the person's agreement before going on.
4. **Choose the methods.** Use `references/methods.md` to pick which methods apply to this company and how to weight them. A company with revenue gets market multiples. A company with a credible multi-year forecast also gets a DCF. Every company gets a calibration to its last round. Say why any method is left out.
5. **Pick the comps.** Choose public comparables (and recent private transactions if the person can supply them) by business model, growth and margin. Pull their multiples as of the quarter end from the data source the person names or a connector provides. Record the source, the date and why each comp was chosen.
6. **Build the model** to the layout in `references/model-layout.md`, in the format the person wants (Excel, Google Sheets, or the fund's own template). Formulas stay live.
7. **Calibrate and roll forward.** Back-solve the inputs that reproduce the last round at its date, then carry them to the quarter end with the changes in the company's metrics and in the comps.
8. **Reconcile.** Weigh the methods into an enterprise value, bridge to equity value (add cash, subtract debt and debt-like items), and allocate the equity value to the share classes to get the fund's value per share and in total. Show a range from the sensitivities.
9. **Check it.** Run the review checklist below and fix every failure.
10. **Write the memo** to `references/memo-template.md`.
11. **Report back.** The proposed mark and range, the change from last quarter and why, the model and the memo, every assumption the person needs to confirm, and every input still missing. If a connector can record a mark, offer to record the approved value, with the memo attached as support.

## Review checklist

- [ ] Every input has a source and an as-of date at or before the quarter end.
- [ ] Every output is a formula; no typed-in results.
- [ ] The calibration reproduces the last round price at its date, or the memo explains why it can't.
- [ ] Comps are chosen for stated reasons, priced as of the quarter end, and the data source is named.
- [ ] The DCF discount rate and terminal assumptions are stated and fit the company's stage.
- [ ] The equity bridge uses quarter-end cash and debt.
- [ ] The allocation follows the actual preference stack, including any participation, caps and seniority.
- [ ] The method matches last quarter's, or the change is explained.
- [ ] The range reflects the sensitivities, and the mark sits inside it.
- [ ] A move of more than 25% from last quarter's mark is explained in the memo by specific evidence.
- [ ] No event after the quarter end moved the number.
- [ ] The memo says who approved the mark, or leaves a placeholder for it.

## In Hemrock Portfolio

This section is the app's addition to the generic skill (the rest matches the playbook copy). When the session is connected to Portfolio, run the workflow with its tools:

1. **The quarter's choice.** `valuation_methods` lists how each company is carried at a quarter end. Only a holding set to be valued (`set_valuation_method`, method `valued`) is valued; one held at the last round is left alone. The choice is the person's, quarter by quarter.
2. **Read what's on hand.** `valuation_brief` returns the company profile, reported figures with their sources, documents on file, the transactions with round terms, the carried value and cost, last quarter's value, method and memo, and a check of each input above. Read documents with `read_company_document`. Ask the person for the gaps in one message, using the brief's `ask`.
3. **Build and write** as the workflow says. Public comps come from a data source the person names, never from memory.
4. **Save the support.** `save_valuation` stores the memo, the workbook (upload it first with `company_document_upload_url`, or pass it inline) and the proposed value and range. It posts nothing.
5. **Stage the mark.** `propose_valuation_mark` stages the mark for approval, with the valuation id and proposed value that `save_valuation` returned. Show the person the proposal in plain words. It posts only when they approve it, and `valuation_support` and `valuation_support_pack` then show the method and the memo beside the mark.
