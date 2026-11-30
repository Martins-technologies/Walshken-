ALTER TABLE conversations ADD COLUMN meeting_id text;
ALTER TABLE conversations ADD CONSTRAINT conversations_meeting_org_fk
  FOREIGN KEY (meeting_id, org_id) REFERENCES meetings (id, org_id) ON DELETE SET NULL (meeting_id);
ALTER TABLE conversations ADD CONSTRAINT conversations_meeting_link_kind
  CHECK (meeting_id IS NULL OR kind = 'Meeting');
CREATE UNIQUE INDEX conversations_meeting_chat ON conversations (meeting_id) WHERE meeting_id IS NOT NULL;

-- Deleting meeting metadata leaves independently retained chat data inaccessible.
-- The application requires the parent meeting and the participant on every read.
