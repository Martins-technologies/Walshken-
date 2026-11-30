-- Run in the production migration transaction after the chat attachment schema.
SET LOCAL search_path TO public, pg_catalog;

DO $chat_document_disposal_runtime$
DECLARE
  relation regclass := to_regclass('public.doc_chat_uploads');
  runtime_oid oid;
  owner_oid oid;
  blocked_role text;
BEGIN
  SELECT oid INTO runtime_oid FROM pg_roles
    WHERE rolname='walshken_production_app' AND NOT rolsuper AND NOT rolbypassrls;
  SELECT relowner INTO owner_oid FROM pg_class WHERE oid=relation AND relrowsecurity;
  IF current_schema()<>'public' OR runtime_oid IS NULL OR owner_oid IS NULL
    OR pg_has_role(runtime_oid,owner_oid,'MEMBER')
    OR NOT has_column_privilege(runtime_oid,'public.doc_entries','chat_only','SELECT')
    OR NOT has_column_privilege(runtime_oid,'public.doc_entries','chat_only','INSERT')
    OR NOT has_function_privilege(runtime_oid,'public.walshken_source_disposal_allowed(text,jsonb,jsonb)','EXECUTE')
    OR NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='doc_chat_uploads'
      AND policyname='walshken_chat_document_runtime') THEN
    RAISE EXCEPTION 'Private chat document or source disposal runtime is unavailable';
  END IF;

  REVOKE ALL ON TABLE public.doc_chat_uploads FROM PUBLIC,walshken_production_app;
  FOR blocked_role IN SELECT rolname FROM pg_roles WHERE rolname IN
    ('anon','authenticated','service_role','walshken_preview_app','walshken_review_app','walshken_role_qa_runtime')
  LOOP
    EXECUTE format('REVOKE ALL ON TABLE public.doc_chat_uploads FROM %I',blocked_role);
    IF has_any_column_privilege(blocked_role,relation,'SELECT,INSERT,UPDATE,REFERENCES')
      OR has_table_privilege(blocked_role,relation,'DELETE,TRUNCATE,TRIGGER') THEN
      RAISE EXCEPTION 'Unexpected access to public.doc_chat_uploads by %',blocked_role;
    END IF;
  END LOOP;
  GRANT SELECT,DELETE ON TABLE public.doc_chat_uploads TO walshken_production_app;
  GRANT INSERT(document_id,org_id,conversation_id),UPDATE(message_id,recipient_ids)
    ON TABLE public.doc_chat_uploads TO walshken_production_app;
END;
$chat_document_disposal_runtime$;

DROP POLICY IF EXISTS approved_source_disposal_only ON public.doc_chat_uploads;
CREATE POLICY approved_source_disposal_only ON public.doc_chat_uploads AS RESTRICTIVE
  FOR DELETE TO walshken_production_app USING (
    org_id='walshken'
    AND public.walshken_source_disposal_allowed('doc_chat_uploads',to_jsonb(doc_chat_uploads),NULL::jsonb)
  );
