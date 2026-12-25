-- Step 2: collaborative editing, Todo replies, per-member snooze and notice read state.
-- 100% additive; existing D1 triggers remain untouched and satisfied via owner-scoped columns
-- while acted_by_user_id / decided_by_user_id / requested_by_user_id record the actual member.
ALTER TABLE `task` ADD `requested_by_user_id` text REFERENCES `user`(`id`) ON DELETE set null;--> statement-breakpoint
ALTER TABLE `task_event` ADD `acted_by_user_id` text REFERENCES `user`(`id`) ON DELETE set null;--> statement-breakpoint
ALTER TABLE `followup_proposal` ADD `decided_by_user_id` text REFERENCES `user`(`id`) ON DELETE set null;--> statement-breakpoint
ALTER TABLE `work_change` ADD `acted_by_user_id` text REFERENCES `user`(`id`) ON DELETE set null;--> statement-breakpoint
ALTER TABLE `work_proposal` ADD `decided_by_user_id` text REFERENCES `user`(`id`) ON DELETE set null;--> statement-breakpoint
CREATE TABLE `user_task_snooze` (
	`user_id` text NOT NULL,
	`question_id` text NOT NULL,
	`until` integer NOT NULL,
	PRIMARY KEY(`user_id`, `question_id`),
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`question_id`) REFERENCES `task_event`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT `user_snooze_until` CHECK(typeof(`until`) = 'integer' AND `until` >= 0)
);--> statement-breakpoint
CREATE INDEX `user_task_snooze_user_idx` ON `user_task_snooze` (`user_id`, `until`);--> statement-breakpoint
CREATE TABLE `user_todo_notice_read` (
	`user_id` text NOT NULL,
	`kind` text NOT NULL,
	`task_id` text NOT NULL,
	`event_id` text NOT NULL,
	`read_at` integer NOT NULL,
	PRIMARY KEY(`user_id`, `kind`, `task_id`, `event_id`),
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`task_id`) REFERENCES `task`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT `user_notice_read_kind` CHECK(`kind` IN ('dependency', 'stalled', 'instruction_auto_applied')),
	CONSTRAINT `user_notice_read_at` CHECK(typeof(`read_at`) = 'integer' AND `read_at` >= 0)
);--> statement-breakpoint
CREATE INDEX `user_todo_notice_read_user_idx` ON `user_todo_notice_read` (`user_id`, `task_id`);
