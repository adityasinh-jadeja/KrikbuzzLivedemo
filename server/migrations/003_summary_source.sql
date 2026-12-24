-- Whether the AI wrote the summary or it was filled in from the scorecard.
ALTER TABLE innings_summaries ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'template';
