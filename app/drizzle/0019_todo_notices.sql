CREATE TABLE `todo_dependency_notice` (
	`board_id` text NOT NULL,
	`task_id` text NOT NULL,
	`event_id` text NOT NULL,
	`at` integer NOT NULL,
	PRIMARY KEY(`task_id`, `event_id`),
	FOREIGN KEY (`board_id`) REFERENCES `board`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`task_id`) REFERENCES `task`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`event_id`) REFERENCES `task_event`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `todo_dependency_board_at_idx` ON `todo_dependency_notice` (`board_id`,`at`);--> statement-breakpoint
CREATE TABLE `todo_notice_read` (
	`board_id` text NOT NULL,
	`task_id` text NOT NULL,
	`event_id` text NOT NULL,
	`kind` text NOT NULL,
	PRIMARY KEY(`board_id`, `task_id`, `event_id`, `kind`),
	FOREIGN KEY (`board_id`) REFERENCES `board`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`task_id`) REFERENCES `task`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`event_id`) REFERENCES `task_event`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `todo_notice_read_task_idx` ON `todo_notice_read` (`task_id`);
--> statement-breakpoint
-- At this point the new event is visible to the blocker view. The prerequisite
-- was incomplete before this insert, so its membership plus zero remaining
-- blockers is proof of a real >0 to 0 transition. No backfill.
CREATE TRIGGER todo_dependency_notice_on_complete AFTER INSERT ON task_event
WHEN NEW.kind = 'complete'
BEGIN
  INSERT INTO todo_dependency_notice (board_id, task_id, event_id, at)
  SELECT t.board_id, t.id, NEW.id, NEW.occurred_at
  FROM task t
  WHERE t.board_id = (SELECT board_id FROM task WHERE id = NEW.task_id)
    AND t.dependency_ids <> '[]'
    AND t.cancelled_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM task_event e WHERE e.task_id = t.id)
    AND EXISTS (SELECT 1 FROM json_each(t.dependency_ids) d WHERE d.value = NEW.task_id)
    AND NOT EXISTS (SELECT 1 FROM task_blocker b WHERE b.task_id = t.id);
END;
--> statement-breakpoint
-- Explicit dependency changes never synthesize a completion notice.
CREATE TRIGGER todo_dependency_notice_on_edit AFTER UPDATE OF dependency_ids ON task
WHEN OLD.dependency_ids <> NEW.dependency_ids AND (
  EXISTS (SELECT value FROM json_each(OLD.dependency_ids) EXCEPT SELECT value FROM json_each(NEW.dependency_ids))
  OR EXISTS (SELECT value FROM json_each(NEW.dependency_ids) EXCEPT SELECT value FROM json_each(OLD.dependency_ids))
)
BEGIN
  DELETE FROM todo_dependency_notice WHERE task_id = NEW.id;
END;
