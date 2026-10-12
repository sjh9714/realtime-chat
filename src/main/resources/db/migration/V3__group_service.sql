-- Additive migration: old room IDs, memberships, messages and request IDs remain intact.
ALTER TABLE chat_rooms ADD COLUMN owner_id BIGINT REFERENCES users(id);
UPDATE chat_rooms SET owner_id = created_by;
ALTER TABLE chat_rooms ADD COLUMN closed_at TIMESTAMP;
CREATE TABLE room_invitations (
  id BIGSERIAL PRIMARY KEY,
  room_id BIGINT NOT NULL REFERENCES chat_rooms(id),
  token_hash VARCHAR(64) NOT NULL UNIQUE,
  created_at TIMESTAMP NOT NULL,
  expires_at TIMESTAMP NOT NULL,
  revoked_at TIMESTAMP
);
CREATE INDEX idx_invitation_room ON room_invitations(room_id);
CREATE TABLE room_kicks (
  room_id BIGINT NOT NULL REFERENCES chat_rooms(id),
  user_id BIGINT NOT NULL REFERENCES users(id),
  kicked_at TIMESTAMP NOT NULL,
  PRIMARY KEY(room_id, user_id)
);
