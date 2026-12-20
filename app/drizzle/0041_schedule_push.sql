CREATE TABLE `schedule_push` (
	`task_id` text NOT NULL,
	`endpoint` text NOT NULL,
	`due_at` integer NOT NULL,
	`next_at` integer,
	`attempts` integer DEFAULT 0 NOT NULL,
	`signal_at` integer,
	PRIMARY KEY(`task_id`, `endpoint`),
	FOREIGN KEY (`task_id`) REFERENCES `task`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`endpoint`) REFERENCES `push_subscription`(`endpoint`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `schedule_push_next_idx` ON `schedule_push` (`next_at`);--> statement-breakpoint
CREATE INDEX `schedule_push_due_idx` ON `schedule_push` (`due_at`);--> statement-breakpoint
CREATE INDEX `schedule_push_device_idx` ON `schedule_push` (`endpoint`,`signal_at`);--> statement-breakpoint
ALTER TABLE `push_subscription` ADD `registered_at` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
-- Existing devices start receiving reminders at rollout, without a backlog.
UPDATE `push_subscription` SET `registered_at` = unixepoch() * 1000;--> statement-breakpoint
CREATE INDEX `task_schedule_due_idx` ON `task` (`scheduled_at`) WHERE "task"."scheduled_at" IS NOT NULL;
