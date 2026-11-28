-- Run as the database owner in each approved retail database.
CREATE SCHEMA IF NOT EXISTS retail_audit;
CREATE TABLE IF NOT EXISTS retail_audit.form_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  dataset_id text NOT NULL,
  mapping_version text NOT NULL,
  actor_id bigint NOT NULL,
  actor_username text NOT NULL,
  action text NOT NULL CHECK (action IN ('retail.created', 'retail.updated')),
  target_type text NOT NULL,
  target_id text NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  old_values jsonb,
  new_values jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS form_events_dataset_idx ON retail_audit.form_events (dataset_id, id DESC);
