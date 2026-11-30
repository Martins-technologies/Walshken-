-- Run as the migration owner with an explicit production or QA search_path.
DO $runtime$
DECLARE
  schema_name text := current_schema();
  runtime_name text;
  table_name text;
  ignored text;
BEGIN
  runtime_name := CASE schema_name WHEN 'public' THEN 'walshken_production_app'
    WHEN 'walshken_role_qa' THEN 'walshken_role_qa_runtime' END;
  IF runtime_name IS NULL OR NOT EXISTS (
    SELECT 1 FROM pg_roles WHERE rolname=runtime_name AND NOT rolsuper AND NOT rolbypassrls
  ) THEN RAISE EXCEPTION 'Unexpected staff web push runtime'; END IF;

  FOREACH table_name IN ARRAY ARRAY['staff_web_push_subscriptions','staff_web_push_queue']
  LOOP
    EXECUTE format('REVOKE ALL ON %I.%I FROM PUBLIC,%I',schema_name,table_name,runtime_name);
    FOR ignored IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role')
      OR (rolname IN ('walshken_role_qa_runtime','walshken_production_app') AND rolname<>runtime_name)
    LOOP
      EXECUTE format('REVOKE ALL ON %I.%I FROM %I',schema_name,table_name,ignored);
    END LOOP;
    EXECUTE format('GRANT SELECT,INSERT,DELETE ON %I.%I TO %I',schema_name,table_name,runtime_name);
    EXECUTE format('CREATE POLICY walshken_staff_web_push_runtime ON %I.%I TO %I
      USING(org_id=%L) WITH CHECK(org_id=%L)',schema_name,table_name,runtime_name,'walshken','walshken');
  END LOOP;
  EXECUTE format('GRANT UPDATE (session_id,key_id,encrypted_subscription) ON %I.staff_web_push_subscriptions TO %I',schema_name,runtime_name);
  EXECUTE format('GRANT UPDATE (due_at,lease,attempts) ON %I.staff_web_push_queue TO %I',schema_name,runtime_name);
END;
$runtime$;
