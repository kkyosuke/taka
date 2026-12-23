ALTER TABLE `instruction_revision` ADD `hook` text DEFAULT 'on_claim' NOT NULL CONSTRAINT `instruction_hook` CHECK((`hook` IN ('on_pick','on_intake') AND `project_id` IS NULL) OR `hook` IN ('on_claim','on_resume','before_review','on_complete'));--> statement-breakpoint
CREATE INDEX `instruction_scope_hook_idx` ON `instruction_revision` (`board_id`,`project_id`,`hook`,`version`);
