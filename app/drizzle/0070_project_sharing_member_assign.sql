-- Step 4: allow assigning human tasks and schedules to specific editable project members.
-- 100% additive; assigned_to_owner = 1 AND assigned_user_id IS NULL remains backward-compatible (= board owner).
ALTER TABLE `task` ADD `assigned_user_id` text REFERENCES `user`(`id`) ON DELETE set null;--> statement-breakpoint
ALTER TABLE `schedule_revision` ADD `assignee_user_id` text REFERENCES `user`(`id`) ON DELETE set null;--> statement-breakpoint
CREATE INDEX `task_assigned_user_idx` ON `task` (`assigned_user_id`, `assigned_to_owner`, `owner_completed_at`) WHERE `assigned_user_id` IS NOT NULL;
