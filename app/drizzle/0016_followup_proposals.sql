CREATE TABLE `followup_proposal` (
	`id` text PRIMARY KEY NOT NULL,
	`board_id` text NOT NULL,
	`source_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`title` text NOT NULL,
	`description` text NOT NULL,
	`reason` text NOT NULL,
	`created_at` integer NOT NULL,
	`decision` text,
	`decided_by` text,
	`decided_at` integer,
	`created_task_id` text,
	FOREIGN KEY (`board_id`) REFERENCES `board`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`source_id`) REFERENCES `task`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`decided_by`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_task_id`) REFERENCES `task`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`board_id`,`agent_id`) REFERENCES `agent`(`board_id`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "followup_document" CHECK(length(trim("followup_proposal"."title")) BETWEEN 1 AND 160
    AND length(trim("followup_proposal"."description")) BETWEEN 1 AND 10000
    AND length(trim("followup_proposal"."reason")) BETWEEN 1 AND 5000),
	CONSTRAINT "followup_state" CHECK(
    ("followup_proposal"."decision" IS NULL AND "followup_proposal"."decided_by" IS NULL AND "followup_proposal"."decided_at" IS NULL AND "followup_proposal"."created_task_id" IS NULL)
    OR ("followup_proposal"."decision" IS NOT NULL AND "followup_proposal"."decided_by" IS NOT NULL AND "followup_proposal"."decided_at" IS NOT NULL
      AND (("followup_proposal"."decision" = 'approve' AND "followup_proposal"."created_task_id" IS NOT NULL)
        OR ("followup_proposal"."decision" = 'reject' AND "followup_proposal"."created_task_id" IS NULL)))
  )
);
--> statement-breakpoint
CREATE UNIQUE INDEX `followup_pending_uidx` ON `followup_proposal` (`source_id`) WHERE "followup_proposal"."decision" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `followup_created_task_uidx` ON `followup_proposal` (`created_task_id`);--> statement-breakpoint
CREATE INDEX `followup_source_idx` ON `followup_proposal` (`board_id`,`source_id`,`created_at`);

--> statement-breakpoint
CREATE TRIGGER followup_proposal_insert BEFORE INSERT ON followup_proposal
BEGIN
  SELECT CASE WHEN NEW.decision IS NOT NULL OR NOT EXISTS (
    SELECT 1 FROM task_state s
      JOIN agent a ON a.id = NEW.agent_id AND a.board_id = NEW.board_id
    WHERE s.task_id = NEW.source_id AND s.board_id = NEW.board_id
      AND s.assignee_id = a.id AND a.disabled_at IS NULL
      AND s.status IN ('in_progress', 'waiting_for_input')
  ) THEN RAISE(ABORT, 'invalid followup proposal') END;
END;
--> statement-breakpoint
CREATE TRIGGER followup_proposal_decide BEFORE UPDATE ON followup_proposal
BEGIN
  SELECT CASE WHEN OLD.decision IS NOT NULL OR NEW.decision IS NULL
    OR NEW.id IS NOT OLD.id OR NEW.board_id IS NOT OLD.board_id
    OR NEW.source_id IS NOT OLD.source_id OR NEW.agent_id IS NOT OLD.agent_id
    OR NEW.title IS NOT OLD.title OR NEW.description IS NOT OLD.description
    OR NEW.reason IS NOT OLD.reason OR NEW.created_at IS NOT OLD.created_at
    OR NEW.decided_at < OLD.created_at
    OR NOT EXISTS (SELECT 1 FROM board b WHERE b.id = OLD.board_id AND b.owner_id = NEW.decided_by
      AND NOT EXISTS (SELECT 1 FROM user_restriction WHERE user_id = b.owner_id))
    OR (NEW.decision = 'approve' AND NOT EXISTS (
      SELECT 1 FROM task_state s
        JOIN agent a ON a.id = OLD.agent_id AND a.board_id = OLD.board_id
      WHERE s.task_id = OLD.source_id AND s.board_id = OLD.board_id
        AND s.assignee_id = a.id AND a.disabled_at IS NULL
        AND s.status IN ('in_progress', 'waiting_for_input', 'completed')
    ))
    THEN RAISE(ABORT, 'invalid followup proposal') END;
END;
--> statement-breakpoint
-- A single UPDATE decides the proposal and inserts exactly one task. If either
-- write fails, SQLite rolls back the whole statement (also on D1).
CREATE TRIGGER followup_proposal_create AFTER UPDATE ON followup_proposal
WHEN NEW.decision = 'approve'
BEGIN
  INSERT INTO task (id, board_id, request_id, request_updated_at, title, description, created_at)
  VALUES (NEW.created_task_id, NEW.board_id, 'followup:' || OLD.id,
    NEW.decided_at, OLD.title, OLD.description, NEW.decided_at);
END;
--> statement-breakpoint
CREATE TRIGGER followup_proposal_no_delete BEFORE DELETE ON followup_proposal
BEGIN
  SELECT RAISE(ABORT, 'invalid followup proposal');
END;
