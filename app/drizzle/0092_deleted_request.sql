-- Keep only the original board-scoped idempotency key, never task content.
CREATE TABLE deleted_request (
  board_id TEXT NOT NULL REFERENCES board(id) ON DELETE CASCADE,
  request_id TEXT NOT NULL,
  PRIMARY KEY (board_id, request_id)
);
