-- Run as the database administrator in the production migration transaction after
-- the staff chat realtime, workspace roles, and staff chat extras migrations.
SET LOCAL search_path TO public, pg_catalog;

DO $staff_chat_runtime$
DECLARE
  relation record;
  relation_id regclass;
  owner_id oid;
  runtime_id oid;
  qa_schema regnamespace := to_regnamespace('walshken_role_qa');
  blocked_role text;
  column_name text;
  update_allowed boolean;
  delete_allowed boolean;
  delete_scope text;
  same_org text := 'org_id = ''walshken''';
  conversation_scope text := 'EXISTS (SELECT 1 FROM public.conversations c WHERE c.id = %1$I.conversation_id AND c.org_id = %1$I.org_id)';
  message_scope text := 'EXISTS (SELECT 1 FROM public.messages m WHERE m.id = %1$I.message_id AND m.conversation_id = %1$I.conversation_id)';
  check_scope text;
BEGIN
  SELECT oid INTO runtime_id FROM pg_roles WHERE rolname='walshken_production_app' AND NOT rolsuper AND NOT rolbypassrls;
  IF current_schema() <> 'public' OR current_database() <> 'postgres' OR runtime_id IS NULL
     OR (qa_schema IS NOT NULL AND has_schema_privilege(runtime_id,qa_schema,'USAGE,CREATE'))
     OR NOT has_schema_privilege(runtime_id,'public','USAGE')
     OR NOT has_table_privilege(runtime_id,'public.conversations','SELECT')
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.conversations'::regclass)
     OR to_regprocedure('public.walshken_source_disposal_allowed(text,jsonb,jsonb)') IS NULL
     OR NOT has_function_privilege(runtime_id,'public.walshken_source_disposal_allowed(text,jsonb,jsonb)','EXECUTE')
     OR NOT EXISTS (SELECT 1 FROM public.organizations WHERE id='walshken') THEN
    RAISE EXCEPTION 'Staff chat production runtime or schema isolation is invalid';
  END IF;

  FOR relation IN SELECT * FROM (VALUES
    ('staff_chat_stream_clock', ARRAY['version','cleaned_at'], '', false, false, ''),
    ('staff_chat_events', ARRAY[]::text[], '', true, false, ''),
    ('staff_chat_presence', ARRAY['last_seen_at'], '', true, true, ''),
    ('staff_chat_presence_preferences', ARRAY['show_online','show_last_seen','updated_at'], '', false, true, ''),
    ('staff_chat_typing', ARRAY['expires_at'], '', true, true, ''),
    ('staff_chat_message_receipts', ARRAY['read_at'], '', false, true, ''),
    ('staff_chat_send_requests', ARRAY[]::text[], 'message_id', false, true, ''),
    ('staff_chat_member_preferences', ARRAY['favorite','muted','updated_at'], '', false, true, conversation_scope),
    ('staff_chat_conversation_metadata', ARRAY['description','avatar','visibility','team_id','updated_at'], '', false, false, conversation_scope),
    ('staff_chat_moderators', ARRAY[]::text[], 'employee_id', true, true, conversation_scope),
    ('staff_chat_message_metadata', ARRAY[]::text[], 'message_id', false, true, conversation_scope || ' AND ' || message_scope ||
      ' AND (thread_root_id IS NULL OR EXISTS (SELECT 1 FROM public.messages root WHERE root.id = %1$I.thread_root_id AND root.conversation_id = %1$I.conversation_id))'),
    ('staff_chat_peer_restrictions', ARRAY[]::text[], 'employee_id', true, true, ''),
    ('staff_chat_reports', ARRAY['status','decision','reviewed_by','reviewed_at'], '', false, false,
      '(conversation_id IS NULL OR ' || conversation_scope || ') AND (message_id IS NULL OR ' || message_scope || ')'),
    ('staff_custom_roles', ARRAY['name','description','active','revision'], '', false, false, ''),
    ('staff_custom_role_members', ARRAY['role_id','assigned_by','assigned_at'], '', true, true,
      'EXISTS (SELECT 1 FROM public.employees e WHERE e.id = %1$I.employee_id AND e.org_id = %1$I.org_id)'),
    ('staff_feature_permissions', ARRAY['effect','created_by','updated_at'], '', true, true, '')
  ) AS definitions(name, update_columns, lock_column, ordinary_delete, manifest_delete, parent_scope)
  LOOP
    relation_id := to_regclass(format('public.%I',relation.name));
    SELECT relowner INTO owner_id FROM pg_class WHERE oid=relation_id AND relkind='r' AND relrowsecurity;
    IF owner_id IS NULL OR pg_has_role(runtime_id,owner_id,'MEMBER') THEN
      RAISE EXCEPTION 'Unsafe ownership, missing relation, or RLS disabled on public.%',relation.name;
    END IF;

    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC,walshken_production_app',relation.name);
    FOR blocked_role IN SELECT rolname FROM pg_roles WHERE rolname IN
      ('anon','authenticated','service_role','walshken_preview_app','walshken_review_app','walshken_role_qa_runtime')
    LOOP
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM %I',relation.name,blocked_role);
      IF has_any_column_privilege(blocked_role,relation_id,'SELECT,INSERT,UPDATE,REFERENCES')
         OR has_table_privilege(blocked_role,relation_id,'DELETE,TRUNCATE,TRIGGER') THEN
        RAISE EXCEPTION 'Unexpected access to public.% by %',relation.name,blocked_role;
      END IF;
    END LOOP;

    -- The role migration installs a broad policy. Replace it in the same transaction.
    EXECUTE format('DROP POLICY IF EXISTS staff_custom_role_scope ON public.%I',relation.name);
    EXECUTE format('DROP POLICY IF EXISTS staff_chat_production_runtime ON public.%I',relation.name);
    EXECUTE format('DROP POLICY IF EXISTS staff_chat_production_disposal ON public.%I',relation.name);
    EXECUTE format('DROP POLICY IF EXISTS staff_chat_production_lock_only ON public.%I',relation.name);
    check_scope := same_org || CASE WHEN relation.parent_scope = '' THEN '' ELSE ' AND (' || format(relation.parent_scope,relation.name) || ')' END;
    EXECUTE format('CREATE POLICY staff_chat_production_runtime ON public.%I FOR ALL TO walshken_production_app USING (%s) WITH CHECK (%s)',
      relation.name,same_org,check_scope);

    EXECUTE format('GRANT SELECT, INSERT ON TABLE public.%I TO walshken_production_app',relation.name);
    delete_allowed := relation.ordinary_delete OR relation.manifest_delete;
    IF delete_allowed THEN
      EXECUTE format('GRANT DELETE ON TABLE public.%I TO walshken_production_app',relation.name);
    END IF;
    IF relation.manifest_delete THEN
      delete_scope := format('public.walshken_source_disposal_allowed(%L,to_jsonb(%I),NULL::jsonb)',relation.name,relation.name);
      IF relation.ordinary_delete THEN
        delete_scope := 'NULLIF(current_setting(''walshken.source_disposal'',true),'''') IS NULL OR ' || delete_scope;
      END IF;
      EXECUTE format('CREATE POLICY staff_chat_production_disposal ON public.%I AS RESTRICTIVE FOR DELETE TO walshken_production_app USING (%s AND (%s))',
        relation.name,same_org,delete_scope);
    END IF;
    FOREACH column_name IN ARRAY relation.update_columns LOOP
      EXECUTE format('GRANT UPDATE (%I) ON TABLE public.%I TO walshken_production_app',column_name,relation.name);
    END LOOP;
    IF relation.lock_column <> '' THEN
      EXECUTE format('GRANT UPDATE (%I) ON TABLE public.%I TO walshken_production_app',relation.lock_column,relation.name);
      EXECUTE format('CREATE POLICY staff_chat_production_lock_only ON public.%I AS RESTRICTIVE FOR UPDATE TO walshken_production_app USING (true) WITH CHECK (false)',relation.name);
    END IF;

    IF NOT has_table_privilege(runtime_id,relation_id,'SELECT') OR NOT has_table_privilege(runtime_id,relation_id,'INSERT')
       OR has_table_privilege(runtime_id,relation_id,'UPDATE,TRUNCATE,TRIGGER,REFERENCES')
       OR has_table_privilege(runtime_id,relation_id,'DELETE') <> delete_allowed THEN
      RAISE EXCEPTION 'Unexpected production runtime grants on public.%',relation.name;
    END IF;
    FOR column_name IN SELECT attname::text FROM pg_attribute WHERE attrelid=relation_id AND attnum>0 AND NOT attisdropped LOOP
      update_allowed := column_name = ANY(relation.update_columns) OR column_name = relation.lock_column;
      IF has_column_privilege(runtime_id,relation_id,column_name,'UPDATE') <> update_allowed THEN
        RAISE EXCEPTION 'Unexpected UPDATE privilege on public.%.%',relation.name,column_name;
      END IF;
    END LOOP;
  END LOOP;
END;
$staff_chat_runtime$;

-- Channel settings update the title. The existing conversations RLS policy scopes the row.
GRANT UPDATE (title) ON public.conversations TO walshken_production_app;

-- Confidential reports notify only active Super Admin accounts in this organization.
DROP POLICY IF EXISTS staff_chat_production_report_notice ON public.notifications;
CREATE POLICY staff_chat_production_report_notice ON public.notifications FOR INSERT TO walshken_production_app
  WITH CHECK (release_stage = 'production' AND href = '/staff/messages?reports=1'
    AND EXISTS (SELECT 1 FROM public.employees e WHERE e.id = notifications.employee_id
      AND e.org_id = 'walshken' AND e.role = 'super_admin' AND e.status = 'Active' AND e.employment_status <> 'Ended'));
