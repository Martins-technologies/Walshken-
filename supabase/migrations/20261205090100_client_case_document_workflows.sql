ALTER TABLE client_documents
  ADD COLUMN applicant_visible boolean NOT NULL DEFAULT true,
  ADD COLUMN review_stage text CHECK (review_stage IN ('Uploaded','Under review','Verified','Rejected','Replacement requested')),
  ADD COLUMN applicant_review_comment text NOT NULL DEFAULT '' CHECK (length(applicant_review_comment)<=1000);

ALTER TABLE client_preview_document_objects ADD COLUMN applicant_visible boolean NOT NULL DEFAULT true;
ALTER TABLE client_upload_pending_objects ADD COLUMN applicant_visible boolean NOT NULL DEFAULT true;

CREATE TABLE client_case_document_templates (
  id text PRIMARY KEY,
  org_id text NOT NULL REFERENCES organizations(id),
  service text NOT NULL CHECK (length(service) BETWEEN 1 AND 150),
  application_type text NOT NULL DEFAULT '' CHECK (length(application_type)<=120),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 150),
  instructions text NOT NULL CHECK (length(instructions) BETWEEN 1 AND 2000),
  expected_category text CHECK (expected_category IN ('Grade 10 certificate','Grade 12 certificate','Higher education','Employment evidence','CV or resume','Passport','Identity document','Immigration document','Supporting evidence','Other requested document')),
  due_days integer NOT NULL CHECK (due_days BETWEEN 0 AND 366),
  enabled boolean NOT NULL DEFAULT true,
  revision integer NOT NULL DEFAULT 0 CHECK (revision>=0),
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(id,org_id),
  FOREIGN KEY(org_id,updated_by) REFERENCES employees(org_id,id)
);
CREATE UNIQUE INDEX client_case_document_template_title ON client_case_document_templates(org_id,service,application_type,lower(title));

ALTER TABLE client_case_document_requests
  ADD COLUMN template_id text,
  ADD FOREIGN KEY (template_id,org_id) REFERENCES client_case_document_templates(id,org_id);
CREATE UNIQUE INDEX client_case_document_request_template ON client_case_document_requests(org_id,case_id,template_id) WHERE template_id IS NOT NULL;

CREATE TABLE client_document_review_notes (
  id text PRIMARY KEY,
  org_id text NOT NULL,
  case_id text NOT NULL,
  customer_id text NOT NULL,
  document_id text NOT NULL,
  document_version integer NOT NULL,
  employee_id text NOT NULL,
  note text NOT NULL CHECK (length(note) BETWEEN 1 AND 2000),
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (document_id,org_id,case_id,customer_id) REFERENCES client_documents(id,org_id,case_id,customer_id),
  FOREIGN KEY (document_id,document_version) REFERENCES client_document_versions(document_id,version),
  FOREIGN KEY (org_id,employee_id) REFERENCES employees(org_id,id)
);
CREATE INDEX client_document_review_notes_lookup ON client_document_review_notes(org_id,document_id,created_at DESC);

ALTER TABLE client_case_document_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE client_document_review_notes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE client_case_document_templates,client_document_review_notes FROM PUBLIC;

-- App roles still require their existing tenant/ownership policies. These
-- policies additionally prevent applicant-scoped transactions from seeing
-- private documents or staff-only review notes and configuration.
CREATE POLICY client_case_document_templates_staff ON client_case_document_templates AS RESTRICTIVE FOR ALL
  USING (NULLIF(current_setting('walshken.client_customer_id',true),'') IS NULL)
  WITH CHECK (NULLIF(current_setting('walshken.client_customer_id',true),'') IS NULL);
CREATE POLICY client_document_review_notes_staff ON client_document_review_notes AS RESTRICTIVE FOR ALL
  USING (NULLIF(current_setting('walshken.client_customer_id',true),'') IS NULL)
  WITH CHECK (NULLIF(current_setting('walshken.client_customer_id',true),'') IS NULL);

CREATE POLICY client_document_applicant_visibility ON client_documents AS RESTRICTIVE FOR ALL
  USING (NULLIF(current_setting('walshken.client_customer_id',true),'') IS NULL OR applicant_visible)
  WITH CHECK (NULLIF(current_setting('walshken.client_customer_id',true),'') IS NULL OR applicant_visible);
CREATE POLICY client_document_version_applicant_visibility ON client_document_versions AS RESTRICTIVE FOR ALL
  USING (NULLIF(current_setting('walshken.client_customer_id',true),'') IS NULL OR EXISTS (
    SELECT 1 FROM client_documents d WHERE d.id=document_id AND d.org_id=client_document_versions.org_id
      AND d.case_id=client_document_versions.case_id AND d.customer_id=client_document_versions.customer_id AND d.applicant_visible
  ))
  WITH CHECK (NULLIF(current_setting('walshken.client_customer_id',true),'') IS NULL OR
    EXISTS (SELECT 1 FROM client_documents d
      WHERE d.id=document_id AND d.org_id=client_document_versions.org_id AND d.case_id=client_document_versions.case_id
        AND d.customer_id=client_document_versions.customer_id AND d.applicant_visible));
CREATE POLICY client_document_events_staff_read ON client_document_events AS RESTRICTIVE FOR SELECT
  USING (NULLIF(current_setting('walshken.client_customer_id',true),'') IS NULL);
CREATE POLICY client_document_events_client_insert ON client_document_events AS RESTRICTIVE FOR INSERT
  WITH CHECK (NULLIF(current_setting('walshken.client_customer_id',true),'') IS NULL OR (staff_id IS NULL AND EXISTS (
    SELECT 1 FROM client_documents d WHERE d.id=document_id AND d.org_id=client_document_events.org_id
      AND d.case_id=client_document_events.case_id AND d.customer_id=client_document_events.customer_id AND d.applicant_visible
  )));
CREATE POLICY client_document_objects_applicant_visibility ON client_preview_document_objects AS RESTRICTIVE FOR ALL
  USING (NULLIF(current_setting('walshken.client_customer_id',true),'') IS NULL OR applicant_visible)
  WITH CHECK (NULLIF(current_setting('walshken.client_customer_id',true),'') IS NULL OR applicant_visible);
CREATE POLICY client_pending_objects_applicant_visibility ON client_upload_pending_objects AS RESTRICTIVE FOR ALL
  USING (NULLIF(current_setting('walshken.client_customer_id',true),'') IS NULL OR applicant_visible)
  WITH CHECK (NULLIF(current_setting('walshken.client_customer_id',true),'') IS NULL OR applicant_visible);
CREATE POLICY client_document_holds_applicant_visibility ON client_document_holds AS RESTRICTIVE FOR SELECT
  USING (NULLIF(current_setting('walshken.client_customer_id',true),'') IS NULL OR EXISTS (
    SELECT 1 FROM client_documents d WHERE d.id=document_id AND d.org_id=client_document_holds.org_id
      AND d.case_id=client_document_holds.case_id AND d.customer_id=client_document_holds.customer_id AND d.applicant_visible
  ));
CREATE POLICY client_document_disposal_applicant_visibility ON client_document_disposals AS RESTRICTIVE FOR ALL
  USING (NULLIF(current_setting('walshken.client_customer_id',true),'') IS NULL OR EXISTS (
    SELECT 1 FROM client_documents d WHERE d.id=document_id AND d.org_id=client_document_disposals.org_id
      AND d.case_id=client_document_disposals.case_id AND d.customer_id=client_document_disposals.customer_id AND d.applicant_visible
  ))
  WITH CHECK (NULLIF(current_setting('walshken.client_customer_id',true),'') IS NULL OR EXISTS (
    SELECT 1 FROM client_documents d WHERE d.id=document_id AND d.org_id=client_document_disposals.org_id
      AND d.case_id=client_document_disposals.case_id AND d.customer_id=client_document_disposals.customer_id AND d.applicant_visible
  ));
