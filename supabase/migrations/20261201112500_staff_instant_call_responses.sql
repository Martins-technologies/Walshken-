ALTER TABLE meetings ADD COLUMN instant_invitation_expires_at text;
ALTER TABLE meeting_members
  ADD COLUMN instant_invited boolean NOT NULL DEFAULT false,
  ADD COLUMN instant_response text CHECK (instant_response IN ('Accepted','Declined')),
  ADD COLUMN instant_responded_at text,
  ADD CONSTRAINT meeting_members_instant_response_timestamp CHECK ((instant_response IS NULL) = (instant_responded_at IS NULL));

CREATE INDEX meetings_pending_instant_calls ON meetings (instant_invitation_expires_at,org_id)
  WHERE instant_invitation_expires_at IS NOT NULL AND ended_at IS NULL AND cancelled_at IS NULL;
