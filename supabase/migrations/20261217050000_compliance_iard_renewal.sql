-- The annual IARD renewal (FINRA's CRD/IARD Renewal Program), as a compliance item.
--
-- Every adviser with an IARD account, SEC-registered or exempt reporting, pays a renewal statement
-- each December for its state notice filings and its IAR and branch registrations. Form ADV was
-- the only IARD item in the catalog, and the renewal runs on a different clock with steps that
-- can't be redone afterwards, so it gets its own item with the steps written out in the notes.
--
-- FINRA publishes the dates each year in a Regulatory Notice. The deadline here is the 2026
-- cycle's Preliminary Statement payment date (Notice 26-22); the notes give the whole cycle.

insert into compliance_items (id, category, name, short_name, description, frequency, deadline_description, deadline_month, deadline_day, rolling_days, applicability_text, applicability_question, filing_system, filing_portal_url, regulation_url, form_instructions_url, complexity, notes, alert, sort_order, scope) values
('iard-renewal', 'SEC Filings', 'IARD Annual Renewal (FINRA Renewal Program)', 'IARD Renewal',
 'Annual renewal of the firm''s registrations through FINRA''s CRD/IARD Renewal Program. FINRA bills one Preliminary Statement in November covering the coming year''s state notice filing fees, investment adviser representative (IAR) registrations and branch registrations, and the firm pays it from its E-Bill renewal account. A Final Statement in January trues it up for changes made after the preliminary.',
 'Annual',
 'Preliminary Statement payment due early December (December 7 in the 2026 cycle); final payment late January. FINRA sets the dates each year in its renewal notice.',
 12, 7, null,
 'SEC-registered RIAs and Exempt Reporting Advisers with an IARD account. Firms with no state notice filings, IARs or branches may owe little or nothing, but should still review their statement.',
 'Does your firm have an IARD account (any SEC-registered RIA or ERA)?',
 'FINRA Gateway (E-Bill)', 'https://gateway.finra.org/', 'https://www.finra.org/rules-guidance/notices/26-22', null, 'high',
 'The renewal runs in five steps, and the dates move a little each year (2026 cycle in brackets):
1. Preliminary Statements post in E-Bill in early November [Nov 9]. Download and save the renewal reports then. They are replaced when the Final Statements post in January and cannot be recreated.
2. Pay the Preliminary Statement in E-Bill by the early-December deadline [Dec 7; FINRA recommends sending payment by Dec 2]. Payment is mandatory, by E-Bill (recommended), wire or check. Confirm it shows in the E-Bill renewal account.
3. File any terminations or amendments (IARs leaving, state notice filings to withdraw, branches closing) before the late-December CRD/IARD shutdown [Dec 27]. Anything still registered at year end renews. Post-dated terminations cannot be withdrawn, so check them before filing.
4. Review the Final Statement when it posts in early January [Jan 2]. Pay any balance and report discrepancies by the late-January deadline [Jan 22].
5. Late payment brings late fees and can leave the firm ineligible to do business in some states. Some states require more than the fee, so check each state''s renewal requirements.
Keep the IARD account funded and the Gateway login current well before November; the same account pays Form ADV filing fees.',
 null, 30, 'firm')
on conflict (id) do update set
  category = excluded.category,
  name = excluded.name,
  short_name = excluded.short_name,
  description = excluded.description,
  frequency = excluded.frequency,
  deadline_description = excluded.deadline_description,
  deadline_month = excluded.deadline_month,
  deadline_day = excluded.deadline_day,
  rolling_days = excluded.rolling_days,
  applicability_text = excluded.applicability_text,
  applicability_question = excluded.applicability_question,
  filing_system = excluded.filing_system,
  filing_portal_url = excluded.filing_portal_url,
  regulation_url = excluded.regulation_url,
  form_instructions_url = excluded.form_instructions_url,
  complexity = excluded.complexity,
  notes = excluded.notes,
  alert = excluded.alert,
  sort_order = excluded.sort_order,
  scope = excluded.scope,
  updated_at = now();
