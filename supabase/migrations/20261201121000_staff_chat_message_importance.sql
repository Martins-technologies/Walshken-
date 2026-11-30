-- Ordinary messages may use the existing priority field. Only priority
-- announcements retain permission to bypass a conversation mute.
ALTER TABLE staff_chat_message_metadata DROP CONSTRAINT staff_chat_message_metadata_check;
