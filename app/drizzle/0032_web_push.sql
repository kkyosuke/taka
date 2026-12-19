CREATE TABLE `push_subscription` (
	`endpoint` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`event_id` text,
	`next_at` integer,
	`attempts` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`event_id`) REFERENCES `task_event`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `push_user_idx` ON `push_subscription` (`user_id`);--> statement-breakpoint
CREATE INDEX `push_due_idx` ON `push_subscription` (`next_at`);--> statement-breakpoint
CREATE TRIGGER push_question AFTER INSERT ON task_event
WHEN NEW.kind='question'
BEGIN
  UPDATE push_subscription SET event_id=NEW.id,next_at=NEW.occurred_at,attempts=0
    WHERE user_id=(SELECT owner_id FROM board JOIN task ON task.board_id=board.id WHERE task.id=NEW.task_id);
END;
--> statement-breakpoint
CREATE TRIGGER push_device_limit BEFORE INSERT ON push_subscription
WHEN NOT EXISTS (SELECT 1 FROM push_subscription WHERE endpoint=NEW.endpoint)
  AND (SELECT count(*) FROM push_subscription WHERE user_id=NEW.user_id)>=5
BEGIN
  SELECT RAISE(ABORT,'push device limit');
END;
