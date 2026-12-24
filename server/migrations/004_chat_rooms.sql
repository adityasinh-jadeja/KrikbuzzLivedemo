-- Busy matches split chat into rooms, so one message goes to hundreds of fans and not all of them.
ALTER TABLE chat_messages ADD COLUMN room INT NOT NULL DEFAULT 1;
CREATE INDEX chat_messages_room ON chat_messages (match_id, room, id DESC);
