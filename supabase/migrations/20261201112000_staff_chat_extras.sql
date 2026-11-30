CREATE TABLE staff_chat_member_preferences (
  org_id text NOT NULL REFERENCES organizations(id),
  conversation_id text NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  employee_id text NOT NULL,
  favorite boolean NOT NULL DEFAULT false,
  muted boolean NOT NULL DEFAULT false,
  updated_at text NOT NULL,
  PRIMARY KEY (conversation_id,employee_id),
  FOREIGN KEY (org_id,employee_id) REFERENCES employees(org_id,id)
);
CREATE INDEX staff_chat_preferences_employee ON staff_chat_member_preferences(org_id,employee_id);

CREATE TABLE staff_chat_conversation_metadata (
  org_id text NOT NULL REFERENCES organizations(id),
  conversation_id text PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
  description text NOT NULL DEFAULT '' CHECK(length(description)<=500),
  avatar text NOT NULL DEFAULT 'initials' CHECK(avatar IN ('initials','group','work','notice','project','shield')),
  visibility text NOT NULL DEFAULT 'Private' CHECK(visibility IN ('Private','Discoverable','Restricted')),
  team_id text,
  updated_at text NOT NULL,
  FOREIGN KEY (org_id,team_id) REFERENCES units(org_id,id)
);
CREATE INDEX staff_chat_discovery ON staff_chat_conversation_metadata(org_id,visibility,team_id);

CREATE TABLE staff_chat_moderators (
  org_id text NOT NULL REFERENCES organizations(id),
  conversation_id text NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  employee_id text NOT NULL,
  granted_by text NOT NULL,
  created_at text NOT NULL,
  PRIMARY KEY (conversation_id,employee_id),
  FOREIGN KEY (org_id,employee_id) REFERENCES employees(org_id,id),
  FOREIGN KEY (org_id,granted_by) REFERENCES employees(org_id,id),
  FOREIGN KEY (conversation_id,employee_id) REFERENCES conversation_members(conversation_id,employee_id) ON DELETE CASCADE
);

CREATE TABLE staff_chat_message_metadata (
  org_id text NOT NULL REFERENCES organizations(id),
  conversation_id text NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  message_id text PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  thread_root_id text REFERENCES messages(id) ON DELETE SET NULL,
  format text NOT NULL DEFAULT 'plain' CHECK(format IN ('plain','formatted')),
  announcement boolean NOT NULL DEFAULT false,
  priority boolean NOT NULL DEFAULT false,
  CHECK (NOT priority OR announcement),
  CHECK (thread_root_id IS NULL OR (thread_root_id<>message_id AND NOT announcement))
);
CREATE INDEX staff_chat_message_threads ON staff_chat_message_metadata(conversation_id,thread_root_id) WHERE thread_root_id IS NOT NULL;
CREATE INDEX staff_chat_announcements ON staff_chat_message_metadata(org_id,conversation_id,message_id) WHERE announcement;

CREATE TABLE staff_chat_peer_restrictions (
  org_id text NOT NULL REFERENCES organizations(id),
  employee_id text NOT NULL,
  peer_id text NOT NULL,
  created_at text NOT NULL,
  PRIMARY KEY (org_id,employee_id,peer_id),
  FOREIGN KEY (org_id,employee_id) REFERENCES employees(org_id,id),
  FOREIGN KEY (org_id,peer_id) REFERENCES employees(org_id,id),
  CHECK (employee_id<>peer_id)
);
CREATE INDEX staff_chat_peer_inbound ON staff_chat_peer_restrictions(org_id,peer_id,employee_id);

CREATE TABLE staff_chat_reports (
  id text PRIMARY KEY,
  org_id text NOT NULL REFERENCES organizations(id),
  conversation_id text REFERENCES conversations(id) ON DELETE SET NULL,
  message_id text REFERENCES messages(id) ON DELETE SET NULL,
  reporter_id text NOT NULL,
  category text NOT NULL CHECK(category IN ('Harassment','Confidential information','Spam','Other')),
  detail text NOT NULL CHECK(length(detail)<=1200),
  status text NOT NULL DEFAULT 'Pending' CHECK(status IN ('Pending','Reviewed','Dismissed')),
  created_at text NOT NULL,
  reviewed_by text,
  reviewed_at text,
  decision text,
  UNIQUE (org_id,message_id,reporter_id),
  FOREIGN KEY (org_id,reporter_id) REFERENCES employees(org_id,id),
  FOREIGN KEY (org_id,reviewed_by) REFERENCES employees(org_id,id),
  CHECK ((status='Pending')=(reviewed_by IS NULL AND reviewed_at IS NULL AND decision IS NULL))
);
CREATE INDEX staff_chat_report_queue ON staff_chat_reports(org_id,status,created_at DESC,id);

DO $chat_server_access$
DECLARE
  relation text;
  browser_role text;
BEGIN
  FOREACH relation IN ARRAY ARRAY['staff_chat_member_preferences','staff_chat_conversation_metadata','staff_chat_moderators',
    'staff_chat_message_metadata','staff_chat_peer_restrictions','staff_chat_reports'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',relation);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC',relation);
    FOREACH browser_role IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=browser_role) THEN
        EXECUTE format('REVOKE ALL ON %I FROM %I',relation,browser_role);
      END IF;
    END LOOP;
  END LOOP;
END
$chat_server_access$;
