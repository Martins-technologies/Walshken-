-- A message still stores its first document in messages.document_id.
-- Additional documents use immutable, tenant-bound message references.
CREATE UNIQUE INDEX IF NOT EXISTS staff_chat_attachment_document_org
  ON doc_entries(org_id,id);

CREATE TABLE staff_chat_message_attachments (
  org_id text NOT NULL,
  conversation_id text NOT NULL,
  message_id text NOT NULL,
  document_id text NOT NULL,
  position smallint NOT NULL CHECK (position BETWEEN 2 AND 5),
  PRIMARY KEY(message_id,position),
  UNIQUE(message_id,document_id),
  FOREIGN KEY(org_id,conversation_id) REFERENCES conversations(org_id,id),
  FOREIGN KEY(conversation_id,message_id) REFERENCES messages(conversation_id,id),
  FOREIGN KEY(org_id,document_id) REFERENCES doc_entries(org_id,id)
);
CREATE INDEX staff_chat_attachments_document ON staff_chat_message_attachments(org_id,document_id);
ALTER TABLE staff_chat_message_attachments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON staff_chat_message_attachments FROM PUBLIC;

-- A private draft still belongs to a single message; the message may now
-- contain several such drafts.
ALTER TABLE doc_chat_uploads DROP CONSTRAINT IF EXISTS doc_chat_uploads_message_id_key;
CREATE INDEX doc_chat_uploads_message ON doc_chat_uploads(message_id) WHERE message_id IS NOT NULL;

DO $staff_chat_attachment_acl$
DECLARE
  schema_name text := current_schema();
  runtime_role text;
  blocked_role text;
BEGIN
  IF schema_name = 'public' THEN
    runtime_role := 'walshken_production_app';
  ELSIF schema_name = 'walshken_role_qa' THEN
    runtime_role := 'walshken_role_qa_runtime';
  END IF;

  FOR blocked_role IN
    SELECT rolname FROM pg_roles
    WHERE rolname IN ('anon','authenticated','service_role','walshken_preview_app','walshken_review_app',
                      'walshken_production_app','walshken_role_qa_runtime')
    AND rolname IS DISTINCT FROM runtime_role
  LOOP
    EXECUTE format('REVOKE ALL ON %I.staff_chat_message_attachments FROM %I',schema_name,blocked_role);
  END LOOP;

  IF runtime_role IS NOT NULL AND EXISTS (
    SELECT 1 FROM pg_roles WHERE rolname=runtime_role AND NOT rolsuper AND NOT rolbypassrls
  ) THEN
    EXECUTE format('GRANT SELECT, INSERT, DELETE ON %I.staff_chat_message_attachments TO %I',schema_name,runtime_role);
    -- PostgreSQL takes row locks during approved source disposal. The update
    -- policy allows the lock but blocks all row modifications.
    EXECUTE format('GRANT UPDATE (position) ON %I.staff_chat_message_attachments TO %I',schema_name,runtime_role);
    EXECUTE format('CREATE POLICY staff_chat_attachment_select ON %I.staff_chat_message_attachments FOR SELECT TO %I USING (org_id=''walshken'')',schema_name,runtime_role);
    EXECUTE format('CREATE POLICY staff_chat_attachment_insert ON %I.staff_chat_message_attachments FOR INSERT TO %I WITH CHECK (org_id=''walshken'')',schema_name,runtime_role);
    EXECUTE format('CREATE POLICY staff_chat_attachment_lock_only ON %I.staff_chat_message_attachments FOR UPDATE TO %I USING (org_id=''walshken'') WITH CHECK (false)',schema_name,runtime_role);

    IF to_regprocedure(format('%I.walshken_source_disposal_allowed(text,jsonb,jsonb)',schema_name)) IS NOT NULL THEN
      EXECUTE format(
        'CREATE POLICY staff_chat_attachment_dispose ON %I.staff_chat_message_attachments FOR DELETE TO %I
         USING (org_id=''walshken'' AND %I.walshken_source_disposal_allowed(''staff_chat_message_attachments'',to_jsonb(staff_chat_message_attachments),NULL::jsonb))',
        schema_name,runtime_role,schema_name);
    END IF;
  END IF;
END;
$staff_chat_attachment_acl$;
