-- Per-board monthly Live Voice duration usage in seconds (JST calendar month YYYY-MM)
-- and additive reserve/settle accounting columns on live_session.
CREATE TABLE board_live_usage (
  board_id TEXT NOT NULL REFERENCES board(id) ON DELETE CASCADE,
  month TEXT NOT NULL,
  used_seconds INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (board_id, month),
  CONSTRAINT board_live_usage_month CHECK (
    length(month) = 7
    AND month GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]'
    AND CAST(substr(month, 6, 2) AS INTEGER) BETWEEN 1 AND 12
  ),
  CONSTRAINT board_live_usage_seconds CHECK (
    typeof(used_seconds) = 'integer' AND used_seconds >= 0
  )
);

ALTER TABLE live_session ADD COLUMN usage_month TEXT CHECK (
  usage_month IS NULL OR (
    length(usage_month) = 7
    AND usage_month GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]'
    AND CAST(substr(usage_month, 6, 2) AS INTEGER) BETWEEN 1 AND 12
  )
);

ALTER TABLE live_session ADD COLUMN reserved_seconds INTEGER CHECK (
  reserved_seconds IS NULL OR (typeof(reserved_seconds) = 'integer' AND reserved_seconds >= 0)
);

ALTER TABLE live_session ADD COLUMN actual_seconds INTEGER CHECK (
  actual_seconds IS NULL OR (typeof(actual_seconds) = 'integer' AND actual_seconds >= 0)
);

ALTER TABLE live_session ADD COLUMN settled_at INTEGER CHECK (
  settled_at IS NULL OR (typeof(settled_at) = 'integer' AND settled_at >= 0)
);

CREATE INDEX live_session_board_unsettled_idx
  ON live_session (board_id, settled_at, expires_at);
