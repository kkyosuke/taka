ALTER TABLE `agent` ADD `route_intake` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `task` ADD `intake` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `task` ADD `intake_routing_reason` text;
--> statement-breakpoint
CREATE TRIGGER task_claim_intake
BEFORE INSERT ON task_event
WHEN NEW.kind = 'claim' AND EXISTS (
  SELECT 1 FROM task WHERE id = NEW.task_id AND intake = 1 AND assigned_agent_id IS NULL
)
BEGIN
  SELECT RAISE(ABORT, 'invalid task transition');
END;
