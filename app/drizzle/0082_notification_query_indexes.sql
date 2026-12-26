CREATE INDEX IF NOT EXISTS `event_kind_time_idx` ON `task_event` (`kind`,`occurred_at`) WHERE `kind` IN ('question','complete','claim');--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `member_delivery_due_at_idx` ON `member_notification_delivery` (`due_at`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `member_push_due_at_idx` ON `member_push_delivery` (`due_at`);
