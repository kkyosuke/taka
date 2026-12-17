-- Keep task_event references intact while replacing the task_source check.
-- All statements run in one transaction. Recreate under the original name so
-- inserts resolve the deferred references before commit, including on D1.
PRAGMA defer_foreign_keys=ON;
--> statement-breakpoint
CREATE TABLE __transfer_task AS SELECT * FROM task;
--> statement-breakpoint
DROP TABLE task;
--> statement-breakpoint
CREATE TABLE `task` (
	`id` text PRIMARY KEY NOT NULL,
	`board_id` text NOT NULL,
	`project_id` text,
	`title` text NOT NULL,
	`description` text NOT NULL,
	`created_at` integer NOT NULL,
	`created_by` text,
	`request_id` text,
	`request_updated_at` integer,
	`schedule_id` text,
	`revision_at` integer,
	`scheduled_at` integer,
	FOREIGN KEY (`board_id`) REFERENCES `board`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`board_id`,`project_id`) REFERENCES `project`(`board_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`board_id`,`created_by`) REFERENCES `agent`(`board_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`board_id`,`schedule_id`) REFERENCES `schedule`(`board_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`schedule_id`,`revision_at`) REFERENCES `schedule_revision`(`schedule_id`,`effective_at`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "task_title" CHECK(length(trim("task"."title")) > 0),
	CONSTRAINT "task_source" CHECK(
    ("task"."schedule_id" IS NULL AND "task"."revision_at" IS NULL AND "task"."scheduled_at" IS NULL AND (
      ("task"."created_by" IS NOT NULL AND "task"."request_id" IS NULL AND "task"."request_updated_at" IS NULL)
      OR ("task"."created_by" IS NULL AND "task"."request_id" IS NOT NULL AND "task"."request_updated_at" IS NOT NULL AND "task"."request_updated_at" >= "task"."created_at")
    ))
    OR ("task"."created_by" IS NULL AND "task"."request_id" IS NULL AND "task"."request_updated_at" IS NULL AND "task"."schedule_id" IS NOT NULL AND "task"."revision_at" IS NOT NULL AND "task"."scheduled_at" IS NOT NULL AND "task"."revision_at" <= "task"."scheduled_at"))
);
--> statement-breakpoint
INSERT INTO task(id,board_id,project_id,title,description,created_at,created_by,schedule_id,revision_at,scheduled_at)
SELECT id,board_id,project_id,title,description,created_at,created_by,schedule_id,revision_at,scheduled_at FROM __transfer_task;
--> statement-breakpoint
DROP TABLE __transfer_task;
--> statement-breakpoint
CREATE TRIGGER task_origin BEFORE UPDATE ON task
WHEN NEW.id <> OLD.id OR NEW.board_id <> OLD.board_id OR NEW.created_at <> OLD.created_at
  OR NEW.request_id IS NOT OLD.request_id
  OR NEW.created_by IS NOT OLD.created_by OR NEW.schedule_id IS NOT OLD.schedule_id
  OR NEW.scheduled_at IS NOT OLD.scheduled_at
  OR (NEW.revision_at IS NOT OLD.revision_at AND (
    NEW.revision_at < OLD.revision_at OR EXISTS (SELECT 1 FROM task_event WHERE task_id = OLD.id)
  ))
BEGIN
  SELECT RAISE(ABORT, 'immutable task origin');
END;
--> statement-breakpoint
CREATE UNIQUE INDEX `task_request_uidx` ON `task` (`board_id`,`request_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `task_occurrence_uidx` ON `task` (`schedule_id`,`scheduled_at`);--> statement-breakpoint
CREATE INDEX `task_board_time_idx` ON `task` (`board_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `task_project_idx` ON `task` (`board_id`,`project_id`);--> statement-breakpoint
CREATE INDEX `task_due_idx` ON `task` (`board_id`,`scheduled_at`);--> statement-breakpoint
DROP VIEW `task_state`;--> statement-breakpoint
CREATE VIEW `task_state` AS
  SELECT t.id AS task_id, t.board_id, first.agent_id AS assignee_id,
    CASE
      WHEN last.id IS NULL THEN 'pending'
      WHEN last.kind IN ('question','reply') THEN 'waiting_for_input'
      WHEN last.kind = 'complete' THEN 'completed'
      ELSE 'in_progress'
    END AS status,
    coalesce(last.sequence, 0) AS version, last.id AS latest_event_id,
    last.kind AS latest_kind, coalesce(last.occurred_at, t.request_updated_at, t.created_at) AS updated_at
  FROM task t
  LEFT JOIN task_event first ON first.task_id = t.id AND first.sequence = 1
  LEFT JOIN task_event last ON last.task_id = t.id AND last.sequence = (
    SELECT max(sequence) FROM task_event WHERE task_id = t.id
  )
;
