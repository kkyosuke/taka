CREATE TABLE `event_push` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`endpoint` text NOT NULL,
	`topic` text NOT NULL,
	`event_id` text,
	`announcement_id` text,
	`due_at` integer NOT NULL,
	`next_at` integer,
	`attempts` integer DEFAULT 0 NOT NULL,
	`signal_at` integer,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`endpoint`) REFERENCES `push_subscription`(`endpoint`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`event_id`) REFERENCES `task_event`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`announcement_id`) REFERENCES `announcement`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "event_push_source" CHECK(
    ("event_push"."topic" = 'announcement' AND "event_push"."announcement_id" IS NOT NULL AND "event_push"."event_id" IS NULL) OR
    ("event_push"."topic" IN ('completion','schedule_start') AND "event_push"."event_id" IS NOT NULL AND "event_push"."announcement_id" IS NULL)),
	CONSTRAINT "event_push_attempts" CHECK("event_push"."attempts" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `event_push_task_uidx` ON `event_push` (`event_id`,`endpoint`);--> statement-breakpoint
CREATE UNIQUE INDEX `event_push_announcement_uidx` ON `event_push` (`announcement_id`,`endpoint`);--> statement-breakpoint
CREATE INDEX `event_push_next_idx` ON `event_push` (`next_at`);--> statement-breakpoint
CREATE INDEX `event_push_due_idx` ON `event_push` (`due_at`) WHERE "event_push"."event_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `event_push_device_idx` ON `event_push` (`endpoint`,`signal_at`);--> statement-breakpoint
CREATE TABLE `notification_channel_preference` (
	`user_id` text NOT NULL,
	`channel` text NOT NULL,
	`topic` text NOT NULL,
	`enabled` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`user_id`, `channel`, `topic`),
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "channel_topic" CHECK(("notification_channel_preference"."channel" = 'email' AND "notification_channel_preference"."topic" IN ('schedule_overdue','all')) OR
      ("notification_channel_preference"."channel" = 'push' AND "notification_channel_preference"."topic" IN ('question','completion','schedule_start','announcement','schedule_overdue'))),
	CONSTRAINT "channel_enabled" CHECK("notification_channel_preference"."enabled" IN (0,1)),
	CONSTRAINT "channel_updated_at" CHECK(typeof("notification_channel_preference"."updated_at") = 'integer' AND "notification_channel_preference"."updated_at" >= 0)
);
--> statement-breakpoint
CREATE TABLE `schedule_email` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`user_id` text NOT NULL,
	`due_at` integer NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`first_attempt_at` integer,
	`next_attempt_at` integer NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `task`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "schedule_email_status" CHECK("schedule_email"."status" IN ('pending','sent','skipped','failed')),
	CONSTRAINT "schedule_email_attempts" CHECK("schedule_email"."attempts" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `schedule_email_task_uidx` ON `schedule_email` (`task_id`);--> statement-breakpoint
CREATE INDEX `schedule_email_due_idx` ON `schedule_email` (`status`,`next_attempt_at`);--> statement-breakpoint
CREATE INDEX `schedule_email_expiry_idx` ON `schedule_email` (`due_at`);
--> statement-breakpoint
-- Filter each recipient of the original mail triggers without affecting
-- other recipients, the source event, or push delivery.
CREATE TRIGGER email_switch BEFORE INSERT ON notification_delivery
WHEN EXISTS (
  SELECT 1 FROM notification_channel_preference
  WHERE user_id=NEW.user_id AND channel='email' AND topic='all'
    AND (enabled=0 OR updated_at>NEW.next_attempt_at)
)
BEGIN
  SELECT RAISE(IGNORE);
END;
--> statement-breakpoint
-- Disabled questions must not replace a previous pending subscription event.
DROP TRIGGER push_question;
--> statement-breakpoint
CREATE TRIGGER push_question AFTER INSERT ON task_event
WHEN NEW.kind='question'
BEGIN
  UPDATE push_subscription SET event_id=NEW.id,next_at=NEW.occurred_at,attempts=0
    WHERE user_id=(SELECT owner_id FROM board JOIN task ON task.board_id=board.id WHERE task.id=NEW.task_id)
      AND coalesce((
        SELECT enabled AND updated_at<=NEW.occurred_at
        FROM notification_channel_preference
        WHERE user_id=push_subscription.user_id AND channel='push' AND topic='question'
      ),1);
END;
--> statement-breakpoint
-- These three topics opt in explicitly; their delivery never depends on mail.
CREATE VIEW event_push_recipient AS
SELECT s.endpoint, s.user_id, p.topic, max(s.registered_at, p.updated_at) AS enabled_since
FROM push_subscription s
JOIN notification_channel_preference p ON p.user_id=s.user_id
WHERE p.channel='push' AND p.enabled=1 AND p.topic IN ('completion','schedule_start','announcement')
  AND NOT EXISTS (SELECT 1 FROM user_restriction r WHERE r.user_id=s.user_id);
--> statement-breakpoint
CREATE TRIGGER push_task_event AFTER INSERT ON task_event
WHEN NEW.kind IN ('claim','complete')
BEGIN
  INSERT INTO event_push(id,user_id,endpoint,topic,event_id,due_at,next_at)
  SELECT lower(hex(randomblob(16))), d.user_id, d.endpoint, d.topic, NEW.id, NEW.occurred_at, NEW.occurred_at
  FROM task t JOIN board b ON b.id=t.board_id
  JOIN event_push_recipient d ON d.user_id=b.owner_id
  WHERE t.id=NEW.task_id AND t.cancelled_at IS NULL AND d.enabled_since<=NEW.occurred_at
    AND d.topic=CASE WHEN NEW.kind='complete' THEN 'completion'
                     WHEN t.schedule_id IS NOT NULL THEN 'schedule_start' END;
END;
--> statement-breakpoint
CREATE TRIGGER push_publication AFTER INSERT ON announcement
WHEN NEW.published_at IS NOT NULL AND NEW.ended_at IS NULL
BEGIN
  INSERT INTO event_push(id,user_id,endpoint,topic,announcement_id,due_at,next_at)
  SELECT lower(hex(randomblob(16))), user_id, endpoint, topic, NEW.id, NEW.published_at, NEW.published_at
  FROM event_push_recipient WHERE topic='announcement' AND enabled_since<=NEW.published_at;
END;
--> statement-breakpoint
-- Keep attempted/sent receipts so republishing cannot duplicate a notification.
CREATE TRIGGER push_publication_change AFTER UPDATE OF published_at,ended_at ON announcement
WHEN NEW.published_at IS NOT OLD.published_at OR NEW.ended_at IS NOT OLD.ended_at
BEGIN
  DELETE FROM event_push WHERE announcement_id=NEW.id AND attempts=0;
  INSERT INTO event_push(id,user_id,endpoint,topic,announcement_id,due_at,next_at)
  SELECT lower(hex(randomblob(16))), user_id, endpoint, topic, NEW.id, NEW.published_at, NEW.published_at
  FROM event_push_recipient
  WHERE NEW.published_at IS NOT NULL AND NEW.ended_at IS NULL AND topic='announcement'
    AND enabled_since<=NEW.published_at
  ON CONFLICT(announcement_id,endpoint) DO NOTHING;
END;
