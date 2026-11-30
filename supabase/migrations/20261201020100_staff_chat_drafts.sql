CREATE TABLE staff_chat_drafts (
  org_id text NOT NULL,
  conversation_id text NOT NULL,
  employee_id text NOT NULL,
  thread_id text NOT NULL DEFAULT '' CHECK (length(thread_id) <= 80),
  body text NOT NULL CHECK (length(body) <= 4000),
  mentions jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(mentions) = 'array' AND jsonb_array_length(mentions) <= 20),
  formatted boolean NOT NULL DEFAULT false,
  announcement boolean NOT NULL DEFAULT false,
  priority boolean NOT NULL DEFAULT false,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  updated_at text NOT NULL,
  PRIMARY KEY (org_id, conversation_id, employee_id, thread_id),
  FOREIGN KEY (org_id, conversation_id) REFERENCES conversations(org_id, id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, employee_id) REFERENCES employees(org_id, id) ON DELETE CASCADE,
  FOREIGN KEY (conversation_id, employee_id) REFERENCES conversation_members(conversation_id, employee_id) ON DELETE CASCADE,
  CHECK (thread_id = '' OR NOT announcement)
);
CREATE INDEX staff_chat_drafts_expiry ON staff_chat_drafts(updated_at);
ALTER TABLE staff_chat_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON staff_chat_drafts FROM PUBLIC;
DO $draft_acl$
DECLARE browser_role text;
BEGIN
  FOREACH browser_role IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=browser_role) THEN
      EXECUTE format('REVOKE ALL ON staff_chat_drafts FROM %I',browser_role);
    END IF;
  END LOOP;
END
$draft_acl$;
