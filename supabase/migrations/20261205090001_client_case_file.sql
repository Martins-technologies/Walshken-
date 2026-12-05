ALTER TABLE customers ADD COLUMN case_intake_pending_at text;
ALTER TABLE customers ADD CONSTRAINT client_case_intake_account_must_be_unverified
  CHECK (case_intake_pending_at IS NULL OR email_verified_at IS NULL);

ALTER TABLE client_cases ADD COLUMN service_id text REFERENCES services(id);
ALTER TABLE client_cases ADD COLUMN application_type text NOT NULL DEFAULT ''
  CHECK (length(application_type) <= 120);
ALTER TABLE client_cases ADD COLUMN priority text NOT NULL DEFAULT 'Normal'
  CHECK (priority IN ('Low','Normal','High','Urgent'));
CREATE INDEX client_cases_service_lookup ON client_cases(org_id,service_id,application_type)
  WHERE service_id IS NOT NULL;

CREATE TABLE client_case_team_members (
  id text PRIMARY KEY,
  org_id text NOT NULL,
  case_id text NOT NULL,
  employee_id text NOT NULL,
  can_view_finance boolean NOT NULL DEFAULT false,
  assigned_by text NOT NULL,
  assigned_at text NOT NULL,
  ended_by text,
  ended_at text,
  FOREIGN KEY (org_id,case_id) REFERENCES client_cases(org_id,id),
  FOREIGN KEY (org_id,employee_id) REFERENCES employees(org_id,id),
  FOREIGN KEY (org_id,assigned_by) REFERENCES employees(org_id,id),
  FOREIGN KEY (org_id,ended_by) REFERENCES employees(org_id,id),
  CHECK ((ended_at IS NULL) = (ended_by IS NULL)),
  CHECK (ended_at IS NULL OR ended_at >= assigned_at)
);
CREATE UNIQUE INDEX client_case_team_active_member ON client_case_team_members(org_id,case_id,employee_id)
  WHERE ended_at IS NULL;
CREATE INDEX client_case_team_employee ON client_case_team_members(org_id,employee_id,case_id)
  WHERE ended_at IS NULL;
CREATE INDEX client_case_team_history ON client_case_team_members(org_id,case_id,assigned_at DESC,id);

CREATE FUNCTION preserve_client_case_team_membership() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.ended_at IS NOT NULL OR NEW.ended_at IS NULL
    OR (NEW.id,NEW.org_id,NEW.case_id,NEW.employee_id,NEW.can_view_finance,NEW.assigned_by,NEW.assigned_at)
    IS DISTINCT FROM (OLD.id,OLD.org_id,OLD.case_id,OLD.employee_id,OLD.can_view_finance,OLD.assigned_by,OLD.assigned_at)
  THEN
    RAISE EXCEPTION 'Case team membership history is immutable';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER client_case_team_member_history BEFORE UPDATE OR DELETE ON client_case_team_members
  FOR EACH ROW EXECUTE FUNCTION preserve_client_case_team_membership();

ALTER TABLE client_case_team_members ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON client_case_team_members FROM PUBLIC;
CREATE POLICY client_case_team_staff_only ON client_case_team_members AS RESTRICTIVE FOR ALL TO PUBLIC
  USING (NULLIF(current_setting('walshken.client_customer_id', true),'') IS NULL)
  WITH CHECK (NULLIF(current_setting('walshken.client_customer_id', true),'') IS NULL);

-- Direct applicant context may record its own activity. Internal audit rows remain staff-only.
CREATE POLICY client_case_events_staff_audit ON client_case_events AS RESTRICTIVE FOR SELECT TO PUBLIC
  USING (NULLIF(current_setting('walshken.client_customer_id',true),'') IS NULL
    OR customer_id = NULLIF(current_setting('walshken.client_customer_id',true),''));
CREATE POLICY client_case_events_actor_integrity ON client_case_events AS RESTRICTIVE FOR INSERT TO PUBLIC
  WITH CHECK (NULLIF(current_setting('walshken.client_customer_id',true),'') IS NULL
    OR (employee_id IS NULL AND customer_id = NULLIF(current_setting('walshken.client_customer_id',true),'')));
