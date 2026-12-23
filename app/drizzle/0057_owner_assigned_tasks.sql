ALTER TABLE `schedule_revision` ADD `assignee_kind` text DEFAULT 'agent' NOT NULL CONSTRAINT `revision_assignee_kind` CHECK(`assignee_kind` IN ('agent', 'owner'));--> statement-breakpoint
ALTER TABLE `schedule_revision` ADD `assignee_agent_id` text CONSTRAINT `revision_assignee_agent` CHECK(`assignee_kind` = 'agent' OR `assignee_agent_id` IS NULL);--> statement-breakpoint
ALTER TABLE `task` ADD `assigned_to_owner` integer DEFAULT 0 NOT NULL CONSTRAINT `task_assigned_to_owner` CHECK(`assigned_to_owner` IN (0, 1));--> statement-breakpoint
ALTER TABLE `task` ADD `owner_completed_at` integer CONSTRAINT `task_owner_completed_at` CHECK(`owner_completed_at` IS NULL OR (`assigned_to_owner` = 1 AND `cancelled_at` IS NULL AND typeof(`owner_completed_at`) = 'integer'));--> statement-breakpoint
ALTER TABLE `task` ADD `owner_completion_note` text CONSTRAINT `task_owner_completion_note` CHECK(`owner_completion_note` IS NULL OR `owner_completed_at` IS NOT NULL);
