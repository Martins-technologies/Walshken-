-- The timeline exposes approved milestone evidence while restricting the raw
-- draft and returned records in the shared server login's customer context.
ALTER TABLE client_case_milestones ENABLE ROW LEVEL SECURITY;
CREATE POLICY case_file_published_milestones ON client_case_milestones
  AS RESTRICTIVE FOR SELECT
  USING (NULLIF(current_setting('walshken.client_customer_id', true), '') IS NULL
    OR (decision = 'Published' AND customer_id = current_setting('walshken.client_customer_id', true)));

CREATE INDEX client_case_document_events_timeline
  ON client_document_events(org_id, case_id, occurred_at DESC, id DESC);
CREATE INDEX client_case_document_versions_timeline
  ON client_document_versions(org_id, case_id, submitted_at DESC, id DESC);
