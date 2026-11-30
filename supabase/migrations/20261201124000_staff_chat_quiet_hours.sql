ALTER TABLE staff_chat_notification_preferences
  ADD COLUMN quiet_start smallint,
  ADD COLUMN quiet_end smallint,
  ADD CONSTRAINT staff_chat_quiet_time_range CHECK (
    (quiet_start IS NULL AND quiet_end IS NULL) OR
    (quiet_start IS NOT NULL AND quiet_end IS NOT NULL AND quiet_start BETWEEN 0 AND 1439
      AND quiet_end BETWEEN 0 AND 1439 AND quiet_start<>quiet_end)
  );
