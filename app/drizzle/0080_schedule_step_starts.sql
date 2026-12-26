ALTER TABLE `task` ADD `step_start_at` integer;--> statement-breakpoint
CREATE INDEX `task_step_start_idx` ON `task` (`step_start_at`) WHERE `step_start_at` IS NOT NULL;
