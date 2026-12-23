CREATE INDEX IF NOT EXISTS `schedule_revision_board_idx` ON `schedule_revision` (`board_id`,`schedule_id`,`effective_at`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `work_proposal_decided_idx` ON `work_proposal` (`task_id`,`decided_at` DESC) WHERE `decided_at` IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `event_complete_task_idx` ON `task_event` (`task_id`) WHERE `kind` = 'complete';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `event_reply_task_idx` ON `task_event` (`task_id`,`occurred_at` DESC) WHERE `kind` = 'reply';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `task_board_assigned_agent_idx` ON `task` (`board_id`,`assigned_agent_id`) WHERE `assigned_agent_id` IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `task_board_intake_idx` ON `task` (`board_id`,`intake`,`created_at`,`id`) WHERE `assigned_agent_id` IS NULL AND `cancelled_at` IS NULL AND `request_updated_at` IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `log_time_idx` ON `system_log` (`occurred_at` DESC,`id` DESC);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `task_attachment_board_size_idx` ON `task_attachment` (`board_id`,`size`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `task_attachment_artifacts_idx` ON `task_attachment` (`board_id`,`task_id`,`submitted_at` DESC,`id` DESC) WHERE `submitted_by` IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `task_board_blockable_idx` ON `task` (`board_id`,`id`) WHERE `dependency_ids` <> '[]' OR `schedule_id` IS NOT NULL;
