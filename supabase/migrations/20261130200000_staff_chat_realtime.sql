CREATE UNIQUE INDEX IF NOT EXISTS staff_chat_conversation_org_id ON conversations(org_id,id);
CREATE UNIQUE INDEX IF NOT EXISTS staff_chat_message_conversation_id ON messages(conversation_id,id);

CREATE TABLE staff_chat_stream_clock (
  org_id text PRIMARY KEY REFERENCES organizations(id),
  version bigint NOT NULL DEFAULT 0 CHECK (version >= 0),
  cleaned_at text NOT NULL
);

CREATE TABLE staff_chat_events (
  org_id text NOT NULL REFERENCES organizations(id),
  version bigint NOT NULL CHECK (version > 0),
  conversation_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('conversation','activity','membership')),
  occurred_at text NOT NULL,
  PRIMARY KEY (org_id,version),
  FOREIGN KEY (org_id,conversation_id) REFERENCES conversations(org_id,id)
);
CREATE INDEX staff_chat_events_expiry ON staff_chat_events(org_id,occurred_at);

CREATE TABLE staff_chat_presence (
  org_id text NOT NULL,
  employee_id text NOT NULL,
  session_id text NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  last_seen_at text NOT NULL,
  PRIMARY KEY (org_id,employee_id,session_id),
  FOREIGN KEY (org_id,employee_id) REFERENCES employees(org_id,id)
);

CREATE TABLE staff_chat_presence_preferences (
  org_id text NOT NULL,
  employee_id text NOT NULL,
  show_online boolean NOT NULL DEFAULT true,
  show_last_seen boolean NOT NULL DEFAULT false,
  updated_at text NOT NULL,
  PRIMARY KEY (org_id,employee_id),
  FOREIGN KEY (org_id,employee_id) REFERENCES employees(org_id,id)
);

CREATE TABLE staff_chat_typing (
  org_id text NOT NULL,
  conversation_id text NOT NULL,
  employee_id text NOT NULL,
  session_id text NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  expires_at text NOT NULL,
  PRIMARY KEY (org_id,conversation_id,employee_id,session_id),
  FOREIGN KEY (org_id,conversation_id) REFERENCES conversations(org_id,id),
  FOREIGN KEY (org_id,employee_id) REFERENCES employees(org_id,id),
  FOREIGN KEY (conversation_id,employee_id) REFERENCES conversation_members(conversation_id,employee_id) ON DELETE CASCADE
);

CREATE TABLE staff_chat_message_receipts (
  org_id text NOT NULL,
  conversation_id text NOT NULL,
  message_id text NOT NULL,
  employee_id text NOT NULL,
  delivered_at text NOT NULL,
  read_at text,
  PRIMARY KEY (message_id,employee_id),
  FOREIGN KEY (org_id,conversation_id) REFERENCES conversations(org_id,id),
  FOREIGN KEY (conversation_id,message_id) REFERENCES messages(conversation_id,id) ON DELETE CASCADE,
  FOREIGN KEY (org_id,employee_id) REFERENCES employees(org_id,id),
  CHECK (read_at IS NULL OR read_at >= delivered_at)
);
CREATE INDEX staff_chat_receipts_inbox ON staff_chat_message_receipts(org_id,employee_id,conversation_id) WHERE read_at IS NOT NULL;

CREATE TABLE staff_chat_send_requests (
  org_id text NOT NULL,
  employee_id text NOT NULL,
  conversation_id text NOT NULL,
  request_id text NOT NULL,
  request_hash text NOT NULL,
  message_id text NOT NULL,
  created_at text NOT NULL,
  PRIMARY KEY (org_id,employee_id,conversation_id,request_id),
  FOREIGN KEY (org_id,employee_id) REFERENCES employees(org_id,id),
  FOREIGN KEY (org_id,conversation_id) REFERENCES conversations(org_id,id),
  FOREIGN KEY (conversation_id,message_id) REFERENCES messages(conversation_id,id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);

ALTER TABLE staff_chat_stream_clock ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_chat_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_chat_presence ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_chat_presence_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_chat_typing ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_chat_message_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_chat_send_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON staff_chat_stream_clock,staff_chat_events,staff_chat_presence,staff_chat_presence_preferences,
  staff_chat_typing,staff_chat_message_receipts,staff_chat_send_requests FROM PUBLIC;

DO $$
DECLARE role_name text;
BEGIN
  FOR role_name IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role') LOOP
    EXECUTE format('REVOKE ALL ON staff_chat_stream_clock,staff_chat_events,staff_chat_presence,staff_chat_presence_preferences,
      staff_chat_typing,staff_chat_message_receipts,staff_chat_send_requests FROM %I',role_name);
  END LOOP;
END $$;
