CREATE TABLE client_case_workflow_settings (
  org_id text NOT NULL REFERENCES organizations(id),
  service_id text NOT NULL REFERENCES services(id),
  application_type text NOT NULL DEFAULT '' CHECK (length(application_type) <= 120),
  configuration jsonb NOT NULL CHECK (jsonb_typeof(configuration)='object'),
  revision integer NOT NULL DEFAULT 1 CHECK (revision>0),
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id,service_id,application_type),
  FOREIGN KEY (org_id,updated_by) REFERENCES employees(org_id,id)
);

CREATE TABLE client_case_filings (
  id text PRIMARY KEY,
  org_id text NOT NULL,
  case_id text NOT NULL,
  customer_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('Filing','Update','Request','Decision')),
  status text NOT NULL CHECK (
    (kind='Filing' AND status='submitted')
    OR (kind='Update' AND status IN ('preparing','ready','processing'))
    OR (kind='Request' AND status='information')
    OR (kind='Decision' AND status IN ('approved','refused','withdrawn'))
  ),
  status_label text NOT NULL CHECK (length(status_label) BETWEEN 1 AND 80),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 150),
  occurred_at timestamptz NOT NULL,
  next_follow_up_at timestamptz,
  filing_reference text,
  submission_method text,
  confirmation_reference text,
  internal_notes text NOT NULL DEFAULT '' CHECK (length(internal_notes) <= 4000),
  recorded_by text NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id,org_id,case_id,customer_id),
  FOREIGN KEY (org_id,case_id) REFERENCES client_cases(org_id,id),
  FOREIGN KEY (case_id,customer_id) REFERENCES client_cases(id,customer_id),
  FOREIGN KEY (org_id,recorded_by) REFERENCES employees(org_id,id),
  CHECK (kind<>'Filing' OR (length(filing_reference) BETWEEN 1 AND 120 AND length(submission_method) BETWEEN 1 AND 80)),
  CHECK (kind<>'Filing' OR (filing_reference IS NOT NULL AND submission_method IS NOT NULL)),
  CHECK (next_follow_up_at IS NULL OR next_follow_up_at >= occurred_at)
);
CREATE INDEX client_case_filing_history ON client_case_filings(org_id,case_id,occurred_at DESC,recorded_at DESC,id);
CREATE INDEX client_case_filing_outcome ON client_case_filings(org_id,case_id,kind)
  WHERE kind IN ('Filing','Decision');

CREATE TABLE client_case_filing_documents (
  filing_id text NOT NULL,
  org_id text NOT NULL,
  case_id text NOT NULL,
  customer_id text NOT NULL,
  document_id text NOT NULL,
  version integer NOT NULL,
  PRIMARY KEY (filing_id,document_id),
  FOREIGN KEY (filing_id,org_id,case_id,customer_id) REFERENCES client_case_filings(id,org_id,case_id,customer_id),
  FOREIGN KEY (document_id,org_id,case_id,customer_id) REFERENCES client_documents(id,org_id,case_id,customer_id),
  FOREIGN KEY (document_id,version) REFERENCES client_document_versions(document_id,version)
);

CREATE TABLE client_case_closures (
  id text PRIMARY KEY,
  org_id text NOT NULL,
  case_id text NOT NULL,
  action text NOT NULL CHECK (action IN ('Closed','Reopened')),
  reason text NOT NULL CHECK (length(reason) BETWEEN 1 AND 120),
  notes text NOT NULL CHECK (length(notes) BETWEEN 1 AND 4000),
  previous_internal_status text NOT NULL,
  previous_client_status text NOT NULL,
  previous_communication_enabled boolean NOT NULL,
  checklist jsonb NOT NULL CHECK (jsonb_typeof(checklist)='object'),
  recorded_by text NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id,case_id) REFERENCES client_cases(org_id,id),
  FOREIGN KEY (org_id,recorded_by) REFERENCES employees(org_id,id)
);
CREATE INDEX client_case_closure_history ON client_case_closures(org_id,case_id,recorded_at DESC,id);

CREATE FUNCTION preserve_client_case_lifecycle_record() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Case lifecycle records are immutable';
END;
$$;

DO $case_lifecycle$
DECLARE name text;
BEGIN
  FOREACH name IN ARRAY ARRAY['client_case_workflow_settings','client_case_filings','client_case_filing_documents','client_case_closures'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',name);
    EXECUTE format('REVOKE ALL ON TABLE %I FROM PUBLIC',name);
    EXECUTE format('CREATE POLICY case_lifecycle_staff_only ON %I AS RESTRICTIVE FOR ALL TO PUBLIC
      USING (NULLIF(current_setting(''walshken.client_customer_id'',true),'''') IS NULL)
      WITH CHECK (NULLIF(current_setting(''walshken.client_customer_id'',true),'''') IS NULL)',name);
    IF name <> 'client_case_workflow_settings' THEN
      EXECUTE format('CREATE TRIGGER case_lifecycle_immutable BEFORE UPDATE OR DELETE ON %I
        FOR EACH ROW EXECUTE FUNCTION preserve_client_case_lifecycle_record()',name);
    END IF;
  END LOOP;
END;
$case_lifecycle$;
