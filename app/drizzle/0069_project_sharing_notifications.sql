-- Step 3: multi-recipient email and Web Push delivery queues for shared project members,
-- plus per-channel opt-in timestamps on project_member_preference so re-enabling never replays past events.
-- 100% additive; existing single-owner notification tables and triggers remain untouched.
ALTER TABLE `project_member_preference` ADD `email_updated_at` integer DEFAULT 0 NOT NULL CONSTRAINT `project_pref_email_updated` CHECK(typeof(`email_updated_at`) = 'integer' AND `email_updated_at` >= 0);--> statement-breakpoint
ALTER TABLE `project_member_preference` ADD `push_updated_at` integer DEFAULT 0 NOT NULL CONSTRAINT `project_pref_push_updated` CHECK(typeof(`push_updated_at`) = 'integer' AND `push_updated_at` >= 0);--> statement-breakpoint
CREATE TABLE `member_notification_delivery` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`board_id` text NOT NULL,
	`project_id` text NOT NULL,
	`topic` text NOT NULL,
	`event_id` text,
	`task_id` text,
	`due_at` integer NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`first_attempt_at` integer,
	`next_attempt_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`board_id`) REFERENCES `board`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`event_id`) REFERENCES `task_event`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`task_id`) REFERENCES `task`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT `member_delivery_topic` CHECK(`topic` IN ('question', 'completion', 'schedule_start', 'schedule_overdue')),
	CONSTRAINT `member_delivery_source` CHECK((`event_id` IS NOT NULL AND `task_id` IS NULL AND `topic` <> 'schedule_overdue') OR (`event_id` IS NULL AND `task_id` IS NOT NULL AND `topic` = 'schedule_overdue')),
	CONSTRAINT `member_delivery_status` CHECK(`status` IN ('pending', 'sent', 'skipped', 'failed')),
	CONSTRAINT `member_delivery_attempts` CHECK(typeof(`attempts`) = 'integer' AND `attempts` >= 0),
	CONSTRAINT `member_delivery_due_at` CHECK(typeof(`due_at`) = 'integer' AND `due_at` >= 0)
);--> statement-breakpoint
CREATE UNIQUE INDEX `member_delivery_event_user_uidx` ON `member_notification_delivery` (`event_id`, `user_id`) WHERE `event_id` IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `member_delivery_task_user_uidx` ON `member_notification_delivery` (`task_id`, `user_id`) WHERE `task_id` IS NOT NULL;--> statement-breakpoint
CREATE INDEX `member_delivery_pending_idx` ON `member_notification_delivery` (`status`, `next_attempt_at`, `id`);--> statement-breakpoint
CREATE TABLE `member_push_delivery` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`endpoint` text NOT NULL,
	`board_id` text NOT NULL,
	`project_id` text NOT NULL,
	`topic` text NOT NULL,
	`event_id` text,
	`task_id` text,
	`due_at` integer NOT NULL,
	`next_at` integer,
	`attempts` integer DEFAULT 0 NOT NULL,
	`signal_at` integer,
	FOREIGN KEY (`endpoint`) REFERENCES `push_subscription`(`endpoint`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`board_id`) REFERENCES `board`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`event_id`) REFERENCES `task_event`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`task_id`) REFERENCES `task`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT `member_push_topic` CHECK(`topic` IN ('question', 'completion', 'schedule_start', 'schedule_overdue')),
	CONSTRAINT `member_push_source` CHECK((`event_id` IS NOT NULL AND `task_id` IS NULL AND `topic` <> 'schedule_overdue') OR (`event_id` IS NULL AND `task_id` IS NOT NULL AND `topic` = 'schedule_overdue')),
	CONSTRAINT `member_push_attempts` CHECK(typeof(`attempts`) = 'integer' AND `attempts` >= 0),
	CONSTRAINT `member_push_due_at` CHECK(typeof(`due_at`) = 'integer' AND `due_at` >= 0)
);--> statement-breakpoint
CREATE UNIQUE INDEX `member_push_event_endpoint_uidx` ON `member_push_delivery` (`event_id`, `endpoint`) WHERE `event_id` IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `member_push_task_endpoint_uidx` ON `member_push_delivery` (`task_id`, `endpoint`) WHERE `task_id` IS NOT NULL;--> statement-breakpoint
CREATE INDEX `member_push_due_idx` ON `member_push_delivery` (`next_at`, `due_at`, `id`);--> statement-breakpoint
CREATE INDEX `member_push_signal_idx` ON `member_push_delivery` (`user_id`, `endpoint`, `signal_at`);
