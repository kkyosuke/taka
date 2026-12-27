-- 100% additive column for one-off task start date/time; existing rows stay NULL.
ALTER TABLE `task` ADD `start_at` integer;--> statement-breakpoint
CREATE INDEX `task_start_at_idx` ON `task` (`start_at`) WHERE `start_at` IS NOT NULL;
