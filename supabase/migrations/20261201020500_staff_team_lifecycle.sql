CREATE TABLE staff_team_lifecycle (
  org_id text NOT NULL REFERENCES organizations(id),
  team_id text NOT NULL,
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 500),
  visibility text NOT NULL DEFAULT 'Private' CHECK (visibility IN ('Private','Discoverable')),
  archived_at text,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  updated_by text NOT NULL,
  updated_at text NOT NULL,
  PRIMARY KEY (org_id,team_id),
  FOREIGN KEY (org_id,team_id) REFERENCES units(org_id,id),
  FOREIGN KEY (org_id,updated_by) REFERENCES employees(org_id,id)
);

ALTER TABLE staff_team_lifecycle ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE staff_team_lifecycle FROM PUBLIC;
DO $team_lifecycle$
DECLARE browser_role text;
BEGIN
  FOR browser_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role') LOOP
    EXECUTE format('REVOKE ALL ON TABLE staff_team_lifecycle FROM %I',browser_role);
  END LOOP;
END
$team_lifecycle$;
