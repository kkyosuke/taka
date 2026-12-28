ALTER TABLE `request_template` ADD COLUMN `workflow` text;
--> statement-breakpoint
ALTER TABLE `request_template` ADD COLUMN `tag_ids` text NOT NULL DEFAULT '[]';
--> statement-breakpoint
ALTER TABLE `request_template` ADD COLUMN `assigned_agent_id` text;
--> statement-breakpoint
ALTER TABLE `request_template` ADD COLUMN `shared_project_id` text;
--> statement-breakpoint
ALTER TABLE `request_template` ADD COLUMN `created_by_user_id` text;
--> statement-breakpoint
ALTER TABLE `request_template` ADD COLUMN `updated_at` integer NOT NULL DEFAULT 0;
--> statement-breakpoint
CREATE INDEX `request_template_shared_project_idx` ON `request_template` (`shared_project_id`, `name`) WHERE `shared_project_id` IS NOT NULL;
