ALTER TABLE `task` ADD `quick_request` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `task` ADD `quick_project_locked` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `task` ADD `quick_project_reason` text;