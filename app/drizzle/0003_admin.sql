CREATE TABLE `connection_history` (
	`id` integer PRIMARY KEY NOT NULL,
	`started_at` integer NOT NULL,
	`ended_at` integer NOT NULL,
	CONSTRAINT "connection_duration" CHECK("connection_history"."ended_at" > "connection_history"."started_at")
);
--> statement-breakpoint
CREATE INDEX `connection_history_end_idx` ON `connection_history` (`ended_at`);--> statement-breakpoint
ALTER TABLE `announcement` ADD `ended_at` integer;--> statement-breakpoint
ALTER TABLE `operator` ADD `last_accessed_at` integer;--> statement-breakpoint
ALTER TABLE `user_restriction` ADD `reason` text;
--> statement-breakpoint
-- The Node migration maps Better Auth's camelCase and ISO dates to this view.
CREATE VIEW admin_user AS
SELECT id,name,email,email_verified AS verified,created_at AS registered_at FROM user;
--> statement-breakpoint
CREATE TRIGGER restrict_access AFTER INSERT ON user_restriction
BEGIN
  DELETE FROM session WHERE user_id=NEW.user_id;
  UPDATE agent_credential SET revoked_at=NEW.since WHERE revoked_at IS NULL
    AND agent_id IN (SELECT a.id FROM agent a JOIN board b ON b.id=a.board_id WHERE b.owner_id=NEW.user_id);
END;
--> statement-breakpoint
-- Restrictions predating these triggers must also invalidate existing access.
DELETE FROM session WHERE user_id IN (SELECT user_id FROM user_restriction);
--> statement-breakpoint
WITH restricted_keys AS (
  SELECT a.id, r.since FROM agent a JOIN board b ON b.id=a.board_id
  JOIN user_restriction r ON r.user_id=b.owner_id
)
UPDATE agent_credential SET revoked_at=(SELECT since FROM restricted_keys WHERE id=agent_credential.agent_id)
WHERE revoked_at IS NULL AND agent_id IN (SELECT id FROM restricted_keys);
--> statement-breakpoint
CREATE TRIGGER block_session BEFORE INSERT ON session
WHEN EXISTS (SELECT 1 FROM user_restriction r WHERE r.user_id=NEW.user_id)
BEGIN
  SELECT RAISE(ABORT, 'restricted user');
END;
--> statement-breakpoint
CREATE TRIGGER block_key BEFORE INSERT ON agent_credential
WHEN EXISTS (
  SELECT 1 FROM agent a JOIN board b ON b.id=a.board_id
    JOIN user_restriction r ON b.owner_id=r.user_id WHERE a.id=NEW.agent_id
)
BEGIN
  SELECT RAISE(ABORT, 'restricted user');
END;
--> statement-breakpoint
-- Reissuing a key replaces its row. Retain only the past time interval.
CREATE TRIGGER remember_connection BEFORE UPDATE OF token_hash ON agent_credential
WHEN OLD.token_hash<>NEW.token_hash
BEGIN
  INSERT INTO connection_history(started_at,ended_at)
  SELECT OLD.created_at, min(OLD.expires_at,coalesce(OLD.revoked_at,NEW.created_at),NEW.created_at)
  WHERE OLD.created_at<min(OLD.expires_at,coalesce(OLD.revoked_at,NEW.created_at),NEW.created_at);
END;
