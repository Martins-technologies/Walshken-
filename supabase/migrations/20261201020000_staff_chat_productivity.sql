CREATE TABLE staff_chat_user_messages (
  org_id text NOT NULL,
  employee_id text NOT NULL,
  conversation_id text NOT NULL,
  message_id text NOT NULL,
  saved boolean NOT NULL DEFAULT false,
  following boolean NOT NULL DEFAULT false,
  remind_at text,
  updated_at text NOT NULL,
  PRIMARY KEY (org_id,employee_id,conversation_id,message_id),
  FOREIGN KEY (org_id,employee_id) REFERENCES employees(org_id,id) ON DELETE CASCADE,
  FOREIGN KEY (org_id,conversation_id) REFERENCES conversations(org_id,id),
  FOREIGN KEY (conversation_id,employee_id) REFERENCES conversation_members(conversation_id,employee_id) ON DELETE CASCADE,
  FOREIGN KEY (conversation_id,message_id) REFERENCES messages(conversation_id,id) ON DELETE CASCADE
);
CREATE INDEX staff_chat_following_thread ON staff_chat_user_messages(org_id,conversation_id,message_id) WHERE following;
CREATE INDEX staff_chat_reminders_due ON staff_chat_user_messages(org_id,remind_at) WHERE remind_at IS NOT NULL;

CREATE TABLE staff_chat_unread_markers (
  org_id text NOT NULL,
  employee_id text NOT NULL,
  conversation_id text NOT NULL,
  message_id text NOT NULL,
  changed_at text NOT NULL,
  PRIMARY KEY (org_id,employee_id,conversation_id),
  FOREIGN KEY (org_id,employee_id) REFERENCES employees(org_id,id) ON DELETE CASCADE,
  FOREIGN KEY (org_id,conversation_id) REFERENCES conversations(org_id,id),
  FOREIGN KEY (conversation_id,employee_id) REFERENCES conversation_members(conversation_id,employee_id) ON DELETE CASCADE,
  FOREIGN KEY (conversation_id,message_id) REFERENCES messages(conversation_id,id) ON DELETE CASCADE
);

CREATE TABLE staff_chat_mentions (
  org_id text NOT NULL,
  employee_id text NOT NULL,
  conversation_id text NOT NULL,
  message_id text NOT NULL,
  created_at text NOT NULL,
  PRIMARY KEY (org_id,employee_id,conversation_id,message_id),
  FOREIGN KEY (org_id,employee_id) REFERENCES employees(org_id,id) ON DELETE CASCADE,
  FOREIGN KEY (org_id,conversation_id) REFERENCES conversations(org_id,id),
  FOREIGN KEY (conversation_id,employee_id) REFERENCES conversation_members(conversation_id,employee_id) ON DELETE CASCADE,
  FOREIGN KEY (conversation_id,message_id) REFERENCES messages(conversation_id,id) ON DELETE CASCADE
);
CREATE INDEX staff_chat_mentions_inbox ON staff_chat_mentions(org_id,employee_id,created_at DESC,message_id);

CREATE TABLE staff_chat_notification_preferences (
  org_id text NOT NULL,
  employee_id text NOT NULL,
  messages boolean NOT NULL DEFAULT true,
  mentions boolean NOT NULL DEFAULT true,
  replies boolean NOT NULL DEFAULT true,
  announcements boolean NOT NULL DEFAULT true,
  PRIMARY KEY (org_id,employee_id),
  FOREIGN KEY (org_id,employee_id) REFERENCES employees(org_id,id) ON DELETE CASCADE
);

CREATE TABLE staff_chat_scheduled (
  id text PRIMARY KEY,
  org_id text NOT NULL,
  employee_id text NOT NULL,
  conversation_id text NOT NULL,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  due_at text NOT NULL,
  created_at text NOT NULL,
  finished_at text,
  state text NOT NULL DEFAULT 'Pending' CHECK (state IN ('Pending','Sent','Cancelled','Failed')),
  FOREIGN KEY (org_id,employee_id) REFERENCES employees(org_id,id) ON DELETE CASCADE,
  FOREIGN KEY (org_id,conversation_id) REFERENCES conversations(org_id,id),
  FOREIGN KEY (conversation_id,employee_id) REFERENCES conversation_members(conversation_id,employee_id) ON DELETE CASCADE,
  CHECK ((state='Pending' AND finished_at IS NULL) OR (state<>'Pending' AND finished_at IS NOT NULL AND details='{}'::jsonb))
);
CREATE INDEX staff_chat_scheduled_due ON staff_chat_scheduled(org_id,due_at,id) WHERE state='Pending';
CREATE INDEX staff_chat_scheduled_person ON staff_chat_scheduled(org_id,employee_id,due_at DESC);

ALTER TABLE staff_chat_user_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_chat_unread_markers ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_chat_mentions ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_chat_notification_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_chat_scheduled ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON staff_chat_user_messages,staff_chat_unread_markers,staff_chat_mentions,
  staff_chat_notification_preferences,staff_chat_scheduled FROM PUBLIC;
DO $staff_chat_productivity$
DECLARE role_name text;
BEGIN
  FOR role_name IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role') LOOP
    EXECUTE format('REVOKE ALL ON staff_chat_user_messages,staff_chat_unread_markers,staff_chat_mentions,
      staff_chat_notification_preferences,staff_chat_scheduled FROM %I',role_name);
  END LOOP;
END;
$staff_chat_productivity$;
