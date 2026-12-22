CREATE TABLE `instruction_revision` (
	`board_id` text NOT NULL,
	`version` integer NOT NULL,
	`project_id` text,
	`agent_id` text,
	`instructions` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`board_id`, `version`),
	FOREIGN KEY (`board_id`) REFERENCES `board`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`board_id`,`project_id`) REFERENCES `project`(`board_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`board_id`,`agent_id`) REFERENCES `agent`(`board_id`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "instruction_version" CHECK(typeof("instruction_revision"."version") = 'integer' AND "instruction_revision"."version" BETWEEN 1 AND 9007199254740991),
	CONSTRAINT "instruction_size" CHECK(length("instruction_revision"."instructions") <= CASE WHEN "instruction_revision"."project_id" IS NULL THEN 4000 ELSE 1200 END AND instr("instruction_revision"."instructions", char(0)) = 0)
);
--> statement-breakpoint
CREATE INDEX `instruction_scope_idx` ON `instruction_revision` (`board_id`,`project_id`,`version`);--> statement-breakpoint
ALTER TABLE `agent` ADD `manage_instructions` integer DEFAULT false NOT NULL;
