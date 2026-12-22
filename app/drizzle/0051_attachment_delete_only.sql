CREATE TABLE `retired_attachment` (
	`id` text PRIMARY KEY NOT NULL
);
--> statement-breakpoint
ALTER TABLE `task_attachment` ADD `delete_only` integer DEFAULT false NOT NULL;
