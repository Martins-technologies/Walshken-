CREATE TABLE IF NOT EXISTS staff_custom_roles (
  id text PRIMARY KEY,
  org_id text NOT NULL REFERENCES organizations(id),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 2 AND 80),
  description text NOT NULL DEFAULT '',
  active boolean NOT NULL DEFAULT true,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_by text NOT NULL REFERENCES employees(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id,id)
);
CREATE UNIQUE INDEX IF NOT EXISTS staff_custom_role_name ON staff_custom_roles(org_id,lower(name));

CREATE TABLE IF NOT EXISTS staff_custom_role_members (
  employee_id text PRIMARY KEY REFERENCES employees(id) ON DELETE CASCADE,
  org_id text NOT NULL REFERENCES organizations(id),
  role_id text NOT NULL,
  assigned_by text NOT NULL REFERENCES employees(id),
  assigned_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id,role_id) REFERENCES staff_custom_roles(org_id,id)
);
CREATE INDEX IF NOT EXISTS staff_custom_role_roster ON staff_custom_role_members(org_id,role_id,employee_id);

CREATE TABLE IF NOT EXISTS staff_feature_permissions (
  id text PRIMARY KEY,
  org_id text NOT NULL REFERENCES organizations(id),
  principal_type text NOT NULL CHECK (principal_type IN ('role','employee','department','division')),
  principal_id text NOT NULL,
  feature text NOT NULL CHECK (feature IN ('direct','group','teams','channels','announcements','files','audio','video','meetings','recording','projects','tasks','calendar','directory','hr','attendance','shifts','leave','payroll','reports','documents','notifications','settings','audit')),
  action text NOT NULL CHECK (action IN ('view','create','edit','delete','approve','reject','upload','download','export','assign','manage','configure')),
  effect text NOT NULL CHECK (effect IN ('allow','deny')),
  created_by text NOT NULL REFERENCES employees(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id,principal_type,principal_id,feature,action)
);

ALTER TABLE staff_custom_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_custom_role_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_feature_permissions ENABLE ROW LEVEL SECURITY;
DO $custom_role_grants$
DECLARE relation text;
BEGIN
  FOREACH relation IN ARRAY ARRAY['staff_custom_roles','staff_custom_role_members','staff_feature_permissions'] LOOP
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC',relation);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN EXECUTE format('REVOKE ALL ON %I FROM anon',relation); END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN EXECUTE format('REVOKE ALL ON %I FROM authenticated',relation); END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='walshken_production_app') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO walshken_production_app',relation);
      EXECUTE format('CREATE POLICY staff_custom_role_scope ON %I FOR ALL TO walshken_production_app USING (org_id = %L) WITH CHECK (org_id = %L)',relation,'walshken','walshken');
    END IF;
  END LOOP;
END
$custom_role_grants$;
