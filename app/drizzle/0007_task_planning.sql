ALTER TABLE `task` ADD `priority` text DEFAULT 'normal' NOT NULL;--> statement-breakpoint
ALTER TABLE `task` ADD `due_on` text;--> statement-breakpoint
ALTER TABLE `task` ADD `parent_id` text REFERENCES task(id);--> statement-breakpoint
ALTER TABLE `task` ADD `dependency_ids` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `task` ADD `cancelled_at` integer;--> statement-breakpoint
ALTER TABLE `task` ADD `retry_of` text REFERENCES task(id);--> statement-breakpoint
CREATE INDEX `task_parent_idx` ON `task` (`parent_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `task_retry_uidx` ON `task` (`retry_of`);--> statement-breakpoint
DROP VIEW `task_candidate`;--> statement-breakpoint
DROP VIEW `task_state`;--> statement-breakpoint
CREATE VIEW `task_candidate` AS
  SELECT t.id AS task_id, t.board_id, t.scheduled_at
  FROM task t
  WHERE t.cancelled_at IS NULL AND NOT EXISTS (SELECT 1 FROM task_event e WHERE e.task_id = t.id)
    AND (t.schedule_id IS NULL OR (
      (SELECT enabled FROM schedule_revision r WHERE r.schedule_id=t.schedule_id
        ORDER BY effective_at DESC LIMIT 1) = 1
      AND t.revision_at = (SELECT effective_at FROM schedule_revision r
        WHERE r.schedule_id=t.schedule_id AND r.effective_at <= t.scheduled_at
        ORDER BY effective_at DESC LIMIT 1)
      AND EXISTS (SELECT 1 FROM schedule_revision r WHERE r.schedule_id=t.schedule_id
        AND r.effective_at=t.revision_at AND r.enabled=1)
    ))
;--> statement-breakpoint
CREATE VIEW `task_state` AS
  SELECT t.id AS task_id, t.board_id, first.agent_id AS assignee_id,
    CASE
      WHEN t.cancelled_at IS NOT NULL THEN 'cancelled'
      WHEN last.id IS NULL THEN 'pending'
      WHEN last.kind IN ('question','reply') THEN 'waiting_for_input'
      WHEN last.kind = 'complete' THEN 'completed'
      ELSE 'in_progress'
    END AS status,
    coalesce(last.sequence, 0) AS version, last.id AS latest_event_id,
    last.kind AS latest_kind, coalesce(t.cancelled_at, last.occurred_at, t.request_updated_at, t.created_at) AS updated_at
  FROM task t
  LEFT JOIN task_event first ON first.task_id = t.id AND first.sequence = 1
  LEFT JOIN task_event last ON last.task_id = t.id AND last.sequence = (
    SELECT max(sequence) FROM task_event WHERE task_id = t.id
  )
;
--> statement-breakpoint
-- A dependency must finish before claim. Children must finish before parent completion.
CREATE VIEW task_blocker AS
SELECT t.id AS task_id, d.value AS prerequisite
FROM task t, json_each(t.dependency_ids) d
WHERE NOT EXISTS (SELECT 1 FROM task_event e WHERE e.task_id=d.value AND e.kind='complete');
--> statement-breakpoint
CREATE TRIGGER task_work_guard BEFORE INSERT ON task_event
BEGIN
  SELECT RAISE(ABORT, 'invalid task transition')
  WHERE EXISTS (SELECT 1 FROM task WHERE id=NEW.task_id AND cancelled_at IS NOT NULL)
    OR (NEW.kind='claim' AND EXISTS (SELECT 1 FROM task_blocker WHERE task_id=NEW.task_id))
    OR (NEW.kind='complete' AND EXISTS (
      SELECT 1 FROM task c JOIN task_state s ON s.task_id=c.id
      WHERE c.parent_id=NEW.task_id AND s.status NOT IN ('cancelled','completed')
    ));
END;
--> statement-breakpoint
CREATE TRIGGER task_stop_guard BEFORE UPDATE ON task
WHEN OLD.cancelled_at IS NOT NULL OR NEW.retry_of IS NOT OLD.retry_of
  OR (NEW.cancelled_at IS NOT NULL AND (
    EXISTS (SELECT 1 FROM task_event WHERE task_id=NEW.id AND kind='complete')
    OR EXISTS (SELECT 1 FROM task c JOIN task_state s ON s.task_id=c.id
      WHERE c.parent_id=NEW.id AND s.status NOT IN ('cancelled','completed'))
  ))
  OR ((NEW.parent_id IS NOT OLD.parent_id OR NEW.dependency_ids <> OLD.dependency_ids)
    AND EXISTS (SELECT 1 FROM task_event WHERE task_id=NEW.id))
BEGIN
  SELECT RAISE(ABORT, 'invalid task transition');
END;
--> statement-breakpoint
CREATE TRIGGER task_retry_guard BEFORE INSERT ON task
WHEN NEW.retry_of IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM task_state WHERE task_id=NEW.retry_of AND board_id=NEW.board_id
    AND status IN ('cancelled','completed')
)
BEGIN
  SELECT RAISE(ABORT, 'invalid task transition');
END;
--> statement-breakpoint
-- Validate links in the same write, even if two requests race. Unstarted
-- schedule occurrences can disappear on edit and cannot be link targets.
CREATE VIEW invalid_task_link AS
SELECT t.id FROM task t
WHERE t.id=t.parent_id OR (t.parent_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM task p JOIN task_state s ON p.id=s.task_id
  WHERE p.id=t.parent_id AND p.board_id=t.board_id
    AND s.status NOT IN ('completed','cancelled')
    AND (p.schedule_id IS NULL OR s.status<>'pending')
)) OR EXISTS (
  SELECT 1 FROM json_each(t.dependency_ids) d WHERE d.type<>'text' OR NOT EXISTS (
    SELECT 1 FROM task p JOIN task_state s ON p.id=s.task_id
    WHERE p.id=d.value AND p.board_id=t.board_id
      -- Carry over a cancelled prerequisite on retry. It stays blocked until
      -- the owner explicitly replaces or removes that link on the new request.
      AND (s.status<>'cancelled' OR EXISTS (
        SELECT 1 FROM task original, json_each(original.dependency_ids) previous
        WHERE original.id=t.retry_of AND previous.value=p.id
      ))
      AND (p.schedule_id IS NULL OR s.status<>'pending')
  )
);
--> statement-breakpoint
-- Edges point to the work needed for completion. UNION visits each ID once.
CREATE TRIGGER task_links_insert AFTER INSERT ON task
WHEN NEW.parent_id IS NOT NULL OR NEW.dependency_ids <> '[]'
BEGIN
  SELECT RAISE(ABORT, 'invalid task link') WHERE EXISTS (SELECT 1 FROM invalid_task_link WHERE id=NEW.id);
  SELECT RAISE(ABORT, 'cyclic task link') WHERE EXISTS (
    WITH RECURSIVE needed(id) AS (
      SELECT value FROM json_each(NEW.dependency_ids)
      UNION SELECT c.id FROM needed n JOIN task c ON c.parent_id=n.id
      UNION SELECT d.value FROM needed n JOIN task t ON t.id=n.id, json_each(t.dependency_ids) d
    )
    SELECT 1 FROM needed WHERE id=NEW.id
  );
END;
--> statement-breakpoint
CREATE TRIGGER task_links_update AFTER UPDATE OF parent_id,dependency_ids ON task
WHEN NEW.parent_id IS NOT OLD.parent_id OR NEW.dependency_ids <> OLD.dependency_ids
BEGIN
  SELECT RAISE(ABORT, 'invalid task link') WHERE EXISTS (SELECT 1 FROM invalid_task_link WHERE id=NEW.id);
  SELECT RAISE(ABORT, 'cyclic task link') WHERE EXISTS (
    WITH RECURSIVE needed(id) AS (
      SELECT value FROM json_each(NEW.dependency_ids)
      UNION SELECT id FROM task WHERE parent_id=NEW.id
      UNION SELECT c.id FROM needed n JOIN task c ON c.parent_id=n.id
      UNION SELECT d.value FROM needed n JOIN task t ON t.id=n.id, json_each(t.dependency_ids) d
    )
    SELECT 1 FROM needed WHERE id=NEW.id
  );
END;
