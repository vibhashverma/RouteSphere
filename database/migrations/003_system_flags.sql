-- Shared runtime flags (used by incident drills: fault injection must be visible to every process, incl. the worker).
CREATE TABLE system_flags (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX jobs_status_queue ON jobs(status, queue);
