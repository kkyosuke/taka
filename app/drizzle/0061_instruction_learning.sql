CREATE TABLE `board_instruction_learning` (
	`board_id` text PRIMARY KEY NOT NULL,
	`mode` text DEFAULT 'off' NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`board_id`) REFERENCES `board`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT `board_instruction_learning_mode` CHECK(`mode` IN ('off','confirm','auto'))
);--> statement-breakpoint
CREATE TABLE `instruction_learning_lock` (
	`board_id` text PRIMARY KEY NOT NULL,
	`holder_id` text NOT NULL,
	`expires_at` integer NOT NULL,
	FOREIGN KEY (`board_id`) REFERENCES `board`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT `instruction_learning_lock_expires` CHECK(typeof(`expires_at`) = 'integer' AND `expires_at` > 0)
);--> statement-breakpoint
CREATE TABLE `instruction_learning_run` (
	`task_id` text PRIMARY KEY NOT NULL,
	`board_id` text NOT NULL,
	`mode` text NOT NULL,
	`status` text NOT NULL,
	`created_at` integer NOT NULL,
	`finished_at` integer,
	FOREIGN KEY (`task_id`) REFERENCES `task`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`board_id`) REFERENCES `board`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT `instruction_learning_run_mode` CHECK(`mode` IN ('confirm','auto')),
	CONSTRAINT `instruction_learning_run_status` CHECK(`status` IN ('running','skipped','proposed','applied','fallback_confirm','quota_exceeded','failed'))
);--> statement-breakpoint
CREATE INDEX `instruction_learning_run_board_idx` ON `instruction_learning_run` (`board_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `instruction_learning_proposal` (
	`id` text PRIMARY KEY NOT NULL,
	`board_id` text NOT NULL,
	`task_id` text NOT NULL,
	`project_id` text,
	`hook` text NOT NULL,
	`reason` text NOT NULL,
	`policy` text NOT NULL,
	`previous_instructions` text,
	`applied_instructions` text,
	`base_version` integer NOT NULL,
	`applied_version` integer,
	`reverted_version` integer,
	`status` text NOT NULL,
	`fallback_reason` text,
	`created_at` integer NOT NULL,
	`decided_at` integer,
	`acknowledged_at` integer,
	FOREIGN KEY (`board_id`) REFERENCES `board`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`task_id`) REFERENCES `task`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`board_id`,`project_id`) REFERENCES `project`(`board_id`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT `instruction_learning_proposal_hook` CHECK((`hook` IN ('on_pick','on_intake') AND `project_id` IS NULL) OR `hook` IN ('on_claim','on_resume','before_review','on_complete')),
	CONSTRAINT `instruction_learning_proposal_reason` CHECK(length(trim(`reason`)) BETWEEN 1 AND 500 AND instr(`reason`, char(0)) = 0),
	CONSTRAINT `instruction_learning_proposal_policy` CHECK(length(trim(`policy`)) BETWEEN 1 AND 1000 AND instr(`policy`, char(0)) = 0),
	CONSTRAINT `instruction_learning_proposal_prev` CHECK(`previous_instructions` IS NULL OR (length(`previous_instructions`) <= CASE WHEN `project_id` IS NULL THEN 4000 ELSE 1200 END AND instr(`previous_instructions`, char(0)) = 0)),
	CONSTRAINT `instruction_learning_proposal_applied` CHECK(`applied_instructions` IS NULL OR (length(`applied_instructions`) <= CASE WHEN `project_id` IS NULL THEN 4000 ELSE 1200 END AND length(trim(`applied_instructions`)) > 0 AND instr(`applied_instructions`, char(0)) = 0)),
	CONSTRAINT `instruction_learning_proposal_base_version` CHECK(typeof(`base_version`) = 'integer' AND `base_version` >= 0),
	CONSTRAINT `instruction_learning_proposal_applied_version` CHECK(`applied_version` IS NULL OR (typeof(`applied_version`) = 'integer' AND `applied_version` >= 0)),
	CONSTRAINT `instruction_learning_proposal_reverted_version` CHECK(`reverted_version` IS NULL OR (typeof(`reverted_version`) = 'integer' AND `reverted_version` >= 1)),
	CONSTRAINT `instruction_learning_proposal_state` CHECK(
		(`status` = 'pending' AND `previous_instructions` IS NULL AND `applied_instructions` IS NULL AND `applied_version` IS NULL AND `reverted_version` IS NULL AND `decided_at` IS NULL) OR
		(`status` = 'approved' AND `previous_instructions` IS NOT NULL AND `applied_instructions` IS NOT NULL AND `applied_version` IS NOT NULL AND `reverted_version` IS NULL AND `decided_at` IS NOT NULL) OR
		(`status` = 'rejected' AND `previous_instructions` IS NULL AND `applied_instructions` IS NULL AND `applied_version` IS NULL AND `reverted_version` IS NULL AND `decided_at` IS NOT NULL) OR
		(`status` = 'auto_applied' AND `previous_instructions` IS NOT NULL AND `applied_instructions` IS NOT NULL AND `applied_version` IS NOT NULL AND `reverted_version` IS NULL) OR
		(`status` = 'reverted' AND `previous_instructions` IS NOT NULL AND `applied_instructions` IS NOT NULL AND `applied_version` IS NOT NULL AND `reverted_version` IS NOT NULL AND `decided_at` IS NOT NULL)
	)
);--> statement-breakpoint
CREATE INDEX `instruction_learning_proposal_board_idx` ON `instruction_learning_proposal` (`board_id`,`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `instruction_learning_proposal_task_idx` ON `instruction_learning_proposal` (`task_id`);--> statement-breakpoint
ALTER TABLE `instruction_revision` ADD `source` text DEFAULT 'manual' NOT NULL CONSTRAINT `instruction_revision_source` CHECK(`source` IN ('manual','learning_confirm','learning_auto','learning_revert'));
