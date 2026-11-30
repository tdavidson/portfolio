-- AI models have no built-in default any more: each fund chooses its own.
--
-- claude_model and openai_model were NOT NULL with a column default, so every fund had a model
-- saved whether or not anyone picked it, and the default went stale when the provider retired it.
-- New funds now start with no model, and AI calls stop with a "choose a model" message until one
-- is picked in Settings.
--
-- Models already saved are left alone, so no fund stops working when this runs. Settings,
-- setup_status and /setup flag a saved model the provider has retired or is retiring.

alter table public.fund_settings
  alter column claude_model drop default,
  alter column claude_model drop not null,
  alter column openai_model drop default,
  alter column openai_model drop not null;
