-- Apply in the migration transaction with search_path set to the intended
-- Walshken deployment schema. The migration defaults to no runtime access.
DO $team_runtime$
DECLARE
  target_schema text := current_schema();
  runtime_role text;
BEGIN
  CASE target_schema
    WHEN 'public' THEN runtime_role := 'walshken_production_app';
    WHEN 'walshken_role_qa' THEN runtime_role := 'walshken_role_qa_runtime';
    ELSE RAISE EXCEPTION 'Unsupported Walshken deployment schema';
  END CASE;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=runtime_role AND NOT rolsuper AND NOT rolbypassrls)
     OR NOT has_schema_privilege(runtime_role,target_schema,'USAGE')
     OR to_regclass(format('%I.staff_team_lifecycle',target_schema)) IS NULL THEN
    RAISE EXCEPTION 'Walshken team lifecycle runtime scope is not available';
  END IF;
  IF target_schema='walshken_role_qa' AND (has_schema_privilege('walshken_production_app',target_schema,'USAGE')
     OR has_table_privilege(runtime_role,'public.employees','SELECT')) THEN
    RAISE EXCEPTION 'Walshken team lifecycle runtime is not isolated';
  END IF;
  EXECUTE format('GRANT SELECT, INSERT, UPDATE (description,visibility,archived_at,revision,updated_by,updated_at) ON TABLE %I.staff_team_lifecycle TO %I',target_schema,runtime_role);
  EXECUTE format('CREATE POLICY staff_team_lifecycle_runtime ON %I.staff_team_lifecycle TO %I USING (org_id = %L) WITH CHECK (org_id = %L)',
    target_schema,runtime_role,'walshken','walshken');
END
$team_runtime$;
