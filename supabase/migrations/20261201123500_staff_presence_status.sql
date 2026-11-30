ALTER TABLE staff_chat_presence_preferences
  ADD COLUMN manual_status text NOT NULL DEFAULT 'auto'
    CHECK (manual_status IN ('auto','available','busy','away','dnd')),
  ADD COLUMN status_text text NOT NULL DEFAULT ''
    CHECK (char_length(status_text) <= 120);
