CREATE TABLE `notification_delivery` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`topic` text NOT NULL,
	`event_id` text,
	`announcement_id` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`first_attempt_at` integer,
	`next_attempt_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`event_id`) REFERENCES `task_event`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`announcement_id`) REFERENCES `announcement`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "delivery_source" CHECK(("notification_delivery"."topic" = 'announcement' AND "notification_delivery"."announcement_id" IS NOT NULL AND "notification_delivery"."event_id" IS NULL) OR
 ("notification_delivery"."topic" IN ('question','completion','schedule_start') AND "notification_delivery"."announcement_id" IS NULL AND "notification_delivery"."event_id" IS NOT NULL)),
	CONSTRAINT "delivery_status" CHECK("notification_delivery"."status" IN ('pending','sent','skipped','failed')),
	CONSTRAINT "delivery_attempts" CHECK("notification_delivery"."attempts" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `delivery_event_uidx` ON `notification_delivery` (`event_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `delivery_announcement_uidx` ON `notification_delivery` (`announcement_id`,`user_id`);--> statement-breakpoint
CREATE INDEX `delivery_due_idx` ON `notification_delivery` (`status`,`next_attempt_at`);
--> statement-breakpoint
-- Enqueue in the same transaction as the event, including writes from MCP.
CREATE TRIGGER notify_task AFTER INSERT ON task_event
WHEN NEW.kind IN ('claim','question','complete')
BEGIN
  INSERT INTO notification_delivery(id,user_id,topic,event_id,next_attempt_at)
  SELECT lower(hex(randomblob(16))), b.owner_id, n.topic, NEW.id, NEW.occurred_at
  FROM task t JOIN board b ON b.id=t.board_id
  CROSS JOIN (SELECT CASE NEW.kind WHEN 'claim' THEN 'schedule_start'
      WHEN 'complete' THEN 'completion' ELSE 'question' END AS topic) n
  LEFT JOIN notification_preference p ON p.user_id=b.owner_id AND p.topic=n.topic
  WHERE t.id=NEW.task_id AND (NEW.kind <> 'claim' OR t.schedule_id IS NOT NULL)
    AND coalesce(p.enabled, n.topic <> 'schedule_start');
END;
--> statement-breakpoint
-- Only future publications enqueue mail. Existing announcements are not backfilled.
CREATE VIEW announcement_recipient AS
SELECT u.id FROM user u
LEFT JOIN notification_preference p ON p.user_id=u.id AND p.topic='announcement'
WHERE coalesce(p.enabled,1) AND NOT EXISTS (
  SELECT 1 FROM user_restriction r WHERE r.user_id=u.id
);
--> statement-breakpoint
CREATE TRIGGER notify_publication AFTER INSERT ON announcement
WHEN NEW.published_at IS NOT NULL
BEGIN
  INSERT INTO notification_delivery(id,user_id,topic,announcement_id,next_attempt_at)
  SELECT lower(hex(randomblob(16))), id, 'announcement', NEW.id, NEW.published_at
  FROM announcement_recipient;
END;
--> statement-breakpoint
CREATE TRIGGER notify_publication_change AFTER UPDATE OF published_at ON announcement
WHEN NEW.published_at IS NOT OLD.published_at
BEGIN
  DELETE FROM notification_delivery
    WHERE announcement_id=NEW.id AND status='pending' AND attempts=0;
  INSERT INTO notification_delivery(id,user_id,topic,announcement_id,next_attempt_at)
  SELECT lower(hex(randomblob(16))), id, 'announcement', NEW.id, NEW.published_at
  FROM announcement_recipient WHERE NEW.published_at IS NOT NULL
  ON CONFLICT(announcement_id,user_id) DO NOTHING;
END;
