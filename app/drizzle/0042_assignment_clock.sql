ALTER TABLE `task` ADD `assigned_at` integer;
--> statement-breakpoint
-- Initial reservations use created_at. For previously changed reservations
-- there is no historical timestamp, so allow a full hour from rollout.
UPDATE task SET assigned_at = CAST(round(unixepoch('subsec') * 1000) AS INTEGER)
WHERE assigned_agent_id IS NOT NULL AND assignment_version > 0
  AND scheduled_at IS NULL AND cancelled_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM task_event WHERE task_id = task.id);
--> statement-breakpoint
-- Covers manual changes, MCP intake and automatic routing in the same write.
CREATE TRIGGER task_assignment_clock AFTER UPDATE OF assigned_agent_id ON task
WHEN NEW.assigned_agent_id IS NOT OLD.assigned_agent_id
BEGIN
  UPDATE task SET assigned_at = CASE WHEN NEW.assigned_agent_id IS NOT NULL
    THEN CAST(round(unixepoch('subsec') * 1000) AS INTEGER) END
  WHERE id = NEW.id;
END;
