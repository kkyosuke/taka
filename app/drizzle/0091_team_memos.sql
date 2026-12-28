-- Shared-project human-only team memos with @mentions and dedicated email/push queues.
-- Strictly isolated from task_event / AI / MCP tables. 100% additive.
CREATE TABLE `task_memo` (
	`id` text PRIMARY KEY NOT NULL,
	`board_id` text NOT NULL,
	`task_id` text NOT NULL,
	`project_id` text NOT NULL,
	`author_user_id` text NOT NULL,
	`body` text NOT NULL,
	`mention_user_ids` text DEFAULT '[]' NOT NULL,
	`mention_all` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`board_id`, `task_id`) REFERENCES `task`(`board_id`, `id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`board_id`, `project_id`) REFERENCES `project`(`board_id`, `id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`author_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT `task_memo_body` CHECK(length(trim(`body`)) BETWEEN 1 AND 2000 AND instr(`body`, char(0)) = 0),
	CONSTRAINT `task_memo_mentions` CHECK(json_valid(`mention_user_ids`) AND json_type(`mention_user_ids`) = 'array'),
	CONSTRAINT `task_memo_mention_all` CHECK(`mention_all` IN (0, 1)),
	CONSTRAINT `task_memo_created_at` CHECK(typeof(`created_at`) = 'integer' AND `created_at` >= 0)
);--> statement-breakpoint
CREATE INDEX `task_memo_task_idx` ON `task_memo` (`board_id`, `task_id`, `created_at`, `id`);--> statement-breakpoint
CREATE INDEX `task_memo_project_idx` ON `task_memo` (`project_id`, `created_at`);--> statement-breakpoint
CREATE TABLE `task_memo_read` (
	`user_id` text NOT NULL,
	`task_id` text NOT NULL,
	`read_at` integer NOT NULL,
	PRIMARY KEY (`user_id`, `task_id`),
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`task_id`) REFERENCES `task`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT `task_memo_read_at` CHECK(typeof(`read_at`) = 'integer' AND `read_at` >= 0)
);--> statement-breakpoint
CREATE TABLE `mention_notification_preference` (
	`user_id` text NOT NULL,
	`channel` text NOT NULL,
	`enabled` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY (`user_id`, `channel`),
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT `mention_pref_channel` CHECK(`channel` IN ('email', 'push')),
	CONSTRAINT `mention_pref_enabled` CHECK(`enabled` IN (0, 1)),
	CONSTRAINT `mention_pref_updated_at` CHECK(typeof(`updated_at`) = 'integer' AND `updated_at` >= 0)
);--> statement-breakpoint
CREATE TABLE `mention_email_delivery` (
	`id` text PRIMARY KEY NOT NULL,
	`memo_id` text NOT NULL,
	`user_id` text NOT NULL,
	`board_id` text NOT NULL,
	`project_id` text NOT NULL,
	`task_id` text NOT NULL,
	`due_at` integer NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`first_attempt_at` integer,
	`next_attempt_at` integer NOT NULL,
	FOREIGN KEY (`memo_id`) REFERENCES `task_memo`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`board_id`) REFERENCES `board`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`task_id`) REFERENCES `task`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT `mention_email_status` CHECK(`status` IN ('pending', 'sent', 'skipped', 'failed')),
	CONSTRAINT `mention_email_attempts` CHECK(typeof(`attempts`) = 'integer' AND `attempts` >= 0),
	CONSTRAINT `mention_email_due_at` CHECK(typeof(`due_at`) = 'integer' AND `due_at` >= 0)
);--> statement-breakpoint
CREATE UNIQUE INDEX `mention_email_memo_user_uidx` ON `mention_email_delivery` (`memo_id`, `user_id`);--> statement-breakpoint
CREATE INDEX `mention_email_pending_idx` ON `mention_email_delivery` (`status`, `next_attempt_at`, `id`);--> statement-breakpoint
CREATE INDEX `mention_email_due_at_idx` ON `mention_email_delivery` (`due_at`);--> statement-breakpoint
CREATE TABLE `mention_push_delivery` (
	`id` text PRIMARY KEY NOT NULL,
	`memo_id` text NOT NULL,
	`user_id` text NOT NULL,
	`endpoint` text NOT NULL,
	`board_id` text NOT NULL,
	`project_id` text NOT NULL,
	`task_id` text NOT NULL,
	`due_at` integer NOT NULL,
	`next_at` integer,
	`attempts` integer DEFAULT 0 NOT NULL,
	`signal_at` integer,
	FOREIGN KEY (`memo_id`) REFERENCES `task_memo`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`endpoint`) REFERENCES `push_subscription`(`endpoint`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`board_id`) REFERENCES `board`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`task_id`) REFERENCES `task`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT `mention_push_attempts` CHECK(typeof(`attempts`) = 'integer' AND `attempts` >= 0),
	CONSTRAINT `mention_push_due_at` CHECK(typeof(`due_at`) = 'integer' AND `due_at` >= 0)
);--> statement-breakpoint
CREATE UNIQUE INDEX `mention_push_memo_endpoint_uidx` ON `mention_push_delivery` (`memo_id`, `endpoint`);--> statement-breakpoint
CREATE INDEX `mention_push_due_idx` ON `mention_push_delivery` (`next_at`, `due_at`, `id`);--> statement-breakpoint
CREATE INDEX `mention_push_due_at_idx` ON `mention_push_delivery` (`due_at`);--> statement-breakpoint
CREATE INDEX `mention_push_signal_idx` ON `mention_push_delivery` (`user_id`, `endpoint`, `signal_at`);
