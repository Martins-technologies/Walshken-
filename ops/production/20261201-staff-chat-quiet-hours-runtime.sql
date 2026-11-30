-- Run after the quiet-hours migration and staff chat productivity runtime ACLs.
DO $staff_chat_quiet_hours$
DECLARE
  schema_name text := current_schema();
  role_name text;
  table_id regclass := to_regclass(format('%I.staff_chat_notification_preferences',current_schema()));
BEGIN
  role_name := CASE schema_name WHEN 'public' THEN 'walshken_production_app'
    WHEN 'walshken_role_qa' THEN 'walshken_role_qa_runtime' END;
  IF role_name IS NULL OR table_id IS NULL
    OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=role_name AND NOT rolsuper AND NOT rolbypassrls)
    OR NOT EXISTS (SELECT 1 FROM pg_class WHERE oid=table_id AND relrowsecurity)
    OR NOT has_table_privilege(role_name,table_id,'SELECT')
    OR NOT has_column_privilege(role_name,table_id,'messages','UPDATE') THEN
    RAISE EXCEPTION 'Staff chat quiet hours require the scoped productivity runtime';
  END IF;
  EXECUTE format('GRANT UPDATE (quiet_start,quiet_end) ON TABLE %I.staff_chat_notification_preferences TO %I',schema_name,role_name);
END;
$staff_chat_quiet_hours$;
