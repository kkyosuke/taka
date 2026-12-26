-- One-time ticket consumption and per-user concurrency leases for Live Voice sessions.
-- 100% additive table; existing sessions and boards are unaffected.
CREATE TABLE `live_session` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`board_id` text NOT NULL,
	`project_id` text,
	`expires_at` integer NOT NULL,
	`consumed_at` integer,
	`lease_until` integer,
	`ended_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE cascade,
	FOREIGN KEY (`board_id`) REFERENCES `board`(`id`) ON DELETE cascade,
	CONSTRAINT `live_session_exp_check` CHECK(`expires_at` > `created_at`),
	CONSTRAINT `live_session_lease_check` CHECK((`consumed_at` IS NULL AND `lease_until` IS NULL) OR (`consumed_at` IS NOT NULL AND `lease_until` IS NOT NULL AND `lease_until` > `consumed_at`)),
	CONSTRAINT `live_session_ended_check` CHECK(`ended_at` IS NULL OR `ended_at` >= 0)
);--> statement-breakpoint
CREATE INDEX `live_session_user_active_idx` ON `live_session` (`user_id`, `ended_at`, `lease_until`);--> statement-breakpoint
CREATE INDEX `live_session_created_idx` ON `live_session` (`created_at`);
