-- Execute after the draft migration with the intended deployment schema first on search_path.
DO $staff_chat_drafts_runtime$
DECLARE
  schema_name text := current_schema();
  role_name text;
  runtime_id oid;
  owner_id oid;
  table_id regclass;
  blocked_role text;
BEGIN
  role_name := CASE schema_name
    WHEN 'public' THEN 'walshken_production_app'
    WHEN 'walshken_role_qa' THEN 'walshken_role_qa_runtime'
  END;
  IF role_name IS NULL THEN
    RAISE EXCEPTION 'Unrecognized staff chat draft deployment schema';
  END IF;
  SELECT oid INTO runtime_id FROM pg_roles WHERE rolname=role_name AND NOT rolsuper AND NOT rolbypassrls;
  table_id := to_regclass(format('%I.staff_chat_drafts',schema_name));
  SELECT relowner INTO owner_id FROM pg_class WHERE oid=table_id AND relkind='r' AND relrowsecurity;
  IF runtime_id IS NULL OR owner_id IS NULL OR pg_has_role(runtime_id,owner_id,'MEMBER')
    OR NOT has_schema_privilege(runtime_id,schema_name,'USAGE') OR has_schema_privilege(runtime_id,schema_name,'CREATE')
    OR NOT has_table_privilege(runtime_id,format('%I.conversations',schema_name),'SELECT') THEN
    RAISE EXCEPTION 'Unexpected staff chat draft role or schema isolation';
  END IF;
  EXECUTE format('REVOKE ALL ON TABLE %I.staff_chat_drafts FROM PUBLIC,%I',schema_name,role_name);
  FOR blocked_role IN SELECT rolname FROM pg_roles WHERE rolname<>role_name AND rolname IN
    ('anon','authenticated','service_role','walshken_production_app','walshken_preview_app','walshken_review_app','walshken_role_qa_runtime')
  LOOP
    EXECUTE format('REVOKE ALL ON TABLE %I.staff_chat_drafts FROM %I',schema_name,blocked_role);
    IF has_any_column_privilege(blocked_role,table_id,'SELECT,INSERT,UPDATE,REFERENCES')
      OR has_table_privilege(blocked_role,table_id,'DELETE,TRUNCATE,TRIGGER') THEN
      RAISE EXCEPTION 'Unexpected staff chat draft access by %',blocked_role;
    END IF;
  END LOOP;
  EXECUTE format('GRANT SELECT, INSERT, DELETE ON TABLE %I.staff_chat_drafts TO %I',schema_name,role_name);
  EXECUTE format('GRANT UPDATE (body,mentions,formatted,announcement,priority,revision,updated_at) ON TABLE %I.staff_chat_drafts TO %I',schema_name,role_name);
  EXECUTE format('DROP POLICY IF EXISTS staff_chat_drafts_runtime ON %I.staff_chat_drafts',schema_name);
  EXECUTE format('CREATE POLICY staff_chat_drafts_runtime ON %I.staff_chat_drafts FOR ALL TO %I USING (org_id=%L) WITH CHECK (org_id=%L)',
    schema_name,role_name,'walshken','walshken');
END;
$staff_chat_drafts_runtime$;
