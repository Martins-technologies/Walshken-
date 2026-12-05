CREATE TABLE client_case_followups (
  id text PRIMARY KEY,
  org_id text NOT NULL,
  case_id text NOT NULL,
  employee_id text NOT NULL,
  created_by text NOT NULL,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 150),
  kind text NOT NULL DEFAULT 'General' CHECK (length(kind) BETWEEN 1 AND 50),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 3000),
  instructions text NOT NULL DEFAULT '' CHECK (length(instructions) <= 3000),
  priority text NOT NULL DEFAULT 'Normal' CHECK (length(priority) BETWEEN 1 AND 50),
  status text NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending','In progress','Waiting for applicant','Waiting for third party','Completed','Cancelled')),
  due_at timestamptz NOT NULL,
  reminder_at timestamptz,
  time_zone text NOT NULL CHECK (length(time_zone) BETWEEN 1 AND 70),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  schedule_version integer NOT NULL DEFAULT 1 CHECK (schedule_version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  UNIQUE (org_id,case_id,id),
  FOREIGN KEY (org_id,case_id) REFERENCES client_cases(org_id,id),
  FOREIGN KEY (org_id,employee_id) REFERENCES employees(org_id,id),
  FOREIGN KEY (org_id,created_by) REFERENCES employees(org_id,id),
  CHECK (reminder_at IS NULL OR reminder_at < due_at),
  CHECK ((status='Completed') = (completed_at IS NOT NULL))
);

CREATE INDEX client_case_followups_case ON client_case_followups(org_id,case_id,due_at,id);
CREATE INDEX client_case_followups_employee ON client_case_followups(org_id,employee_id,due_at,id);
CREATE INDEX client_case_followups_due ON client_case_followups(org_id,due_at,id) WHERE status NOT IN ('Completed','Cancelled');
CREATE INDEX client_case_followups_reminder ON client_case_followups(org_id,reminder_at,id)
  WHERE reminder_at IS NOT NULL AND status NOT IN ('Completed','Cancelled');

CREATE TABLE client_case_followup_events (
  id text PRIMARY KEY,
  org_id text NOT NULL,
  case_id text NOT NULL,
  followup_id text NOT NULL,
  employee_id text NOT NULL,
  assignee_id text NOT NULL,
  action text NOT NULL CHECK (action IN ('Assigned','Edited','Reassigned','Rescheduled','Status updated','Completed','Cancelled','Reopened')),
  status text NOT NULL CHECK (status IN ('Pending','In progress','Waiting for applicant','Waiting for third party','Completed','Cancelled')),
  due_at timestamptz NOT NULL,
  details text NOT NULL DEFAULT '' CHECK (length(details) <= 1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id,case_id,followup_id) REFERENCES client_case_followups(org_id,case_id,id),
  FOREIGN KEY (org_id,employee_id) REFERENCES employees(org_id,id),
  FOREIGN KEY (org_id,assignee_id) REFERENCES employees(org_id,id)
);

CREATE INDEX client_case_followup_events_history ON client_case_followup_events(org_id,case_id,followup_id,created_at DESC,id DESC);

CREATE TABLE client_case_followup_notices (
  org_id text NOT NULL,
  case_id text NOT NULL,
  followup_id text NOT NULL,
  schedule_version integer NOT NULL CHECK (schedule_version > 0),
  kind text NOT NULL CHECK (kind IN ('Reminder','Overdue')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (followup_id,schedule_version,kind),
  FOREIGN KEY (org_id,case_id,followup_id) REFERENCES client_case_followups(org_id,case_id,id)
);

CREATE TABLE client_case_followup_config (
  org_id text PRIMARY KEY REFERENCES organizations(id),
  task_types text[] NOT NULL CHECK (cardinality(task_types) BETWEEN 1 AND 20),
  priorities text[] NOT NULL CHECK (cardinality(priorities) BETWEEN 1 AND 20),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id,updated_by) REFERENCES employees(org_id,id)
);

DO $case_followup_access$
DECLARE
  relation_name text;
  schema_name text := current_schema();
BEGIN
  FOREACH relation_name IN ARRAY ARRAY['client_case_followups','client_case_followup_events','client_case_followup_notices','client_case_followup_config'] LOOP
    EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY',schema_name,relation_name);
    EXECUTE format('REVOKE ALL ON %I.%I FROM PUBLIC',schema_name,relation_name);
    EXECUTE format('CREATE POLICY case_followup_staff_only ON %I.%I AS RESTRICTIVE FOR ALL TO PUBLIC
      USING (NULLIF(current_setting(''walshken.client_customer_id'',true),'''') IS NULL)
      WITH CHECK (NULLIF(current_setting(''walshken.client_customer_id'',true),'''') IS NULL)',schema_name,relation_name);
  END LOOP;
END
$case_followup_access$;
