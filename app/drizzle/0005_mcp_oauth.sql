CREATE TABLE `mcp_grant` (
	`id` text PRIMARY KEY NOT NULL,
	`agent_id` text NOT NULL,
	`client_hash` text NOT NULL,
	`client_name` text NOT NULL,
	`code_hash` text,
	`challenge` text,
	`redirect_uri` text,
	`access_hash` text,
	`access_until` integer,
	`refresh_hash` text,
	`expires_at` integer NOT NULL,
	`last_used_at` integer,
	FOREIGN KEY (`agent_id`) REFERENCES `agent`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "mcp_grant_phase" CHECK((
      "mcp_grant"."code_hash" IS NOT NULL AND "mcp_grant"."challenge" IS NOT NULL AND "mcp_grant"."redirect_uri" IS NOT NULL
      AND "mcp_grant"."access_hash" IS NULL AND "mcp_grant"."access_until" IS NULL AND "mcp_grant"."refresh_hash" IS NULL
    ) OR (
      "mcp_grant"."code_hash" IS NULL AND "mcp_grant"."challenge" IS NULL AND "mcp_grant"."redirect_uri" IS NULL
      AND "mcp_grant"."access_hash" IS NOT NULL AND "mcp_grant"."access_until" IS NOT NULL AND "mcp_grant"."refresh_hash" IS NOT NULL
    ))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `mcp_grant_agent_id_unique` ON `mcp_grant` (`agent_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `mcp_grant_code_hash_unique` ON `mcp_grant` (`code_hash`);--> statement-breakpoint
CREATE UNIQUE INDEX `mcp_grant_access_hash_unique` ON `mcp_grant` (`access_hash`);--> statement-breakpoint
CREATE UNIQUE INDEX `mcp_grant_refresh_hash_unique` ON `mcp_grant` (`refresh_hash`);
--> statement-breakpoint
CREATE TRIGGER restrict_mcp AFTER INSERT ON user_restriction
BEGIN
  DELETE FROM mcp_grant WHERE agent_id IN (
    SELECT a.id FROM agent a JOIN board b ON b.id=a.board_id WHERE b.owner_id=NEW.user_id
  );
END;
--> statement-breakpoint
CREATE TRIGGER block_mcp BEFORE INSERT ON mcp_grant
WHEN NOT EXISTS (
  SELECT 1 FROM agent a JOIN board b ON b.id=a.board_id
    LEFT JOIN user_restriction r ON b.owner_id=r.user_id
    WHERE a.id=NEW.agent_id AND a.disabled_at IS NULL AND r.user_id IS NULL
)
BEGIN
  SELECT RAISE(ABORT, 'agent unavailable');
END;
