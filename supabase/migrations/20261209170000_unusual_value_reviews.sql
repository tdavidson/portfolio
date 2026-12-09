-- Unusual values (docs/spec/portfolio-monitoring.md §1).
--
-- The pipeline writes a reported figure as usual and, when it is far from the company's previous
-- period for the same metric, raises an `unusual_value` review beside it. A fund can turn the
-- check off; it is on by default.

alter table public.parsing_reviews drop constraint if exists parsing_reviews_issue_type_check;
alter table public.parsing_reviews
  add constraint parsing_reviews_issue_type_check
  check (issue_type in (
    'new_company_detected', 'low_confidence', 'ambiguous_period', 'metric_not_found',
    'company_not_identified', 'duplicate_period', 'deal_extraction', 'routing_low_confidence',
    'multi_company_email', 'diligence_intake_pending',
    'fund_nav', 'fund_capital_call', 'fund_distribution',
    'unusual_value'
  ));

alter table public.fund_settings
  add column if not exists unusual_value_checks boolean not null default true;

comment on column public.fund_settings.unusual_value_checks is
  'Raise a review when an extracted figure is far from the previous period''s (lib/pipeline/unusual-value.ts).';

select public.grant_fund_settings_member_columns();
