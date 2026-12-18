ALTER TABLE `task` ADD `duplicate_of` text REFERENCES task(id) ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE `task` ADD `duplicate_version` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX `task_duplicate_idx` ON `task` (`board_id`,`duplicate_of`);
--> statement-breakpoint
CREATE TRIGGER task_duplicate_group_guard
BEFORE UPDATE OF duplicate_of ON task
WHEN NEW.duplicate_of IS NOT NULL AND (
  NEW.duplicate_of = NEW.id
  OR NOT EXISTS (
    SELECT 1 FROM task r
    WHERE r.id = NEW.duplicate_of
      AND r.board_id = NEW.board_id
      AND r.duplicate_of IS NULL
  )
  OR EXISTS (
    SELECT 1 FROM task m WHERE m.board_id = NEW.board_id AND m.duplicate_of = NEW.id
  )
)
BEGIN
  SELECT RAISE(ABORT, 'invalid duplicate group');
END;

--> statement-breakpoint
CREATE TRIGGER task_duplicate_group_insert_guard
BEFORE INSERT ON task
WHEN NEW.duplicate_of IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'invalid duplicate group');
END;
