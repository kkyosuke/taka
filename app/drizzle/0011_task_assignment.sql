ALTER TABLE `task` ADD `assigned_agent_id` text REFERENCES agent(id);--> statement-breakpoint
ALTER TABLE `task` ADD `assignment_version` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
CREATE TRIGGER task_claim_reservation
BEFORE INSERT ON task_event
WHEN NEW.kind = 'claim' AND EXISTS (
  SELECT 1 FROM task WHERE id = NEW.task_id
  AND assigned_agent_id IS NOT NULL AND assigned_agent_id IS NOT NEW.agent_id
)
BEGIN
  SELECT RAISE(ABORT, 'invalid task transition');
END;
