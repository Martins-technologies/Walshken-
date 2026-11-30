-- Run in the same transaction after the staff chat productivity migration.
-- Choose the intended schema in that transaction with SET LOCAL search_path.
DO $staff_chat_productivity_runtime$
DECLARE
  schema_name text := current_schema();
  role_name text;
  runtime_id oid;
  table_id regclass;
  owner_id oid;
  blocked_role text;
  item record;
  column_name text;
  delete_scope text;
BEGIN
  role_name := CASE schema_name WHEN 'public' THEN 'walshken_production_app'
    WHEN 'walshken_role_qa' THEN 'walshken_role_qa_runtime' END;
  IF role_name IS NULL THEN
    RAISE EXCEPTION 'Unrecognized staff chat productivity deployment schema';
  END IF;
  SELECT oid INTO runtime_id FROM pg_roles WHERE rolname=role_name AND NOT rolsuper AND NOT rolbypassrls;
  IF runtime_id IS NULL OR NOT has_schema_privilege(runtime_id,schema_name,'USAGE')
    OR has_schema_privilege(runtime_id,schema_name,'CREATE')
    OR NOT has_table_privilege(runtime_id,format('%I.conversations',schema_name),'SELECT')
    OR to_regprocedure(format('%I.walshken_source_disposal_allowed(text,jsonb,jsonb)',schema_name)) IS NULL
    OR NOT has_function_privilege(runtime_id,format('%I.walshken_source_disposal_allowed(text,jsonb,jsonb)',schema_name),'EXECUTE') THEN
    RAISE EXCEPTION 'Invalid staff chat productivity database role';
  END IF;

  FOR item IN SELECT * FROM (VALUES
    ('staff_chat_user_messages', ARRAY['saved','following','remind_at','updated_at'], true, false),
    ('staff_chat_unread_markers', ARRAY['message_id','changed_at'], true, false),
    ('staff_chat_mentions', ARRAY['employee_id'], false, true),
    ('staff_chat_notification_preferences', ARRAY['messages','mentions','replies','announcements'], false, false),
    ('staff_chat_scheduled', ARRAY['details','due_at','finished_at','state'], false, false)
  ) definitions(table_name,update_columns,ordinary_delete,lock_only)
  LOOP
    table_id := to_regclass(format('%I.%I',schema_name,item.table_name));
    SELECT relowner INTO owner_id FROM pg_class WHERE oid=table_id AND relkind='r' AND relrowsecurity;
    IF owner_id IS NULL OR pg_has_role(runtime_id,owner_id,'MEMBER') THEN
      RAISE EXCEPTION 'Missing RLS or invalid table ownership for %', item.table_name;
    END IF;
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM PUBLIC,%I',schema_name,item.table_name,role_name);
    FOR blocked_role IN SELECT rolname FROM pg_roles WHERE rolname<>role_name AND rolname IN
      ('anon','authenticated','service_role','walshken_production_app','walshken_preview_app','walshken_review_app','walshken_role_qa_runtime')
    LOOP
      EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM %I',schema_name,item.table_name,blocked_role);
      IF has_any_column_privilege(blocked_role,table_id,'SELECT,INSERT,UPDATE,REFERENCES')
        OR has_table_privilege(blocked_role,table_id,'DELETE,TRUNCATE,TRIGGER') THEN
        RAISE EXCEPTION 'Unexpected staff chat productivity access by %',blocked_role;
      END IF;
    END LOOP;
    EXECUTE format('DROP POLICY IF EXISTS staff_chat_productivity_runtime ON %I.%I',schema_name,item.table_name);
    EXECUTE format('DROP POLICY IF EXISTS staff_chat_productivity_disposal ON %I.%I',schema_name,item.table_name);
    EXECUTE format('DROP POLICY IF EXISTS staff_chat_productivity_lock_only ON %I.%I',schema_name,item.table_name);
    EXECUTE format('CREATE POLICY staff_chat_productivity_runtime ON %I.%I FOR ALL TO %I USING (org_id=%L) WITH CHECK (org_id=%L)',
      schema_name,item.table_name,role_name,'walshken','walshken');
    delete_scope := format('%I.walshken_source_disposal_allowed(%L,to_jsonb(%I),NULL::jsonb)',schema_name,item.table_name,item.table_name);
    IF item.ordinary_delete THEN
      delete_scope := 'NULLIF(current_setting(''walshken.source_disposal'',true),'''') IS NULL OR ' || delete_scope;
    END IF;
    EXECUTE format('CREATE POLICY staff_chat_productivity_disposal ON %I.%I AS RESTRICTIVE FOR DELETE TO %I USING (%s)',
      schema_name,item.table_name,role_name,delete_scope);
    IF item.lock_only THEN
      EXECUTE format('CREATE POLICY staff_chat_productivity_lock_only ON %I.%I AS RESTRICTIVE FOR UPDATE TO %I USING (true) WITH CHECK (false)',
        schema_name,item.table_name,role_name);
    END IF;
    EXECUTE format('GRANT SELECT,INSERT,DELETE ON TABLE %I.%I TO %I',schema_name,item.table_name,role_name);
    FOREACH column_name IN ARRAY item.update_columns LOOP
      EXECUTE format('GRANT UPDATE (%I) ON TABLE %I.%I TO %I',column_name,schema_name,item.table_name,role_name);
    END LOOP;
  END LOOP;
END;
$staff_chat_productivity_runtime$;
