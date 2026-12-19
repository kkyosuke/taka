ALTER TABLE `schedule_revision` ADD `workflow` text;--> statement-breakpoint
ALTER TABLE `task` ADD `flow_step` integer;--> statement-breakpoint
CREATE UNIQUE INDEX `task_flow_step_uidx` ON `task` (`parent_id`,`flow_step`);--> statement-breakpoint
DROP VIEW task_blocker;
--> statement-breakpoint
CREATE VIEW task_blocker AS
SELECT t.id AS task_id, d.value AS prerequisite
FROM task t, json_each(t.dependency_ids) d
WHERE NOT EXISTS (SELECT 1 FROM task_event e WHERE e.task_id=d.value AND e.kind='complete')
UNION ALL
SELECT t.id, d.value
FROM task t JOIN schedule_revision r ON r.schedule_id=t.schedule_id AND r.effective_at=t.revision_at,
  json_each(r.workflow,'$.depends_on') d
WHERE NOT EXISTS (SELECT 1 FROM task_event e WHERE e.task_id=d.value AND e.kind='complete')
UNION ALL
SELECT t.id, prior.id
FROM task t JOIN schedule_revision r ON r.schedule_id=t.schedule_id AND r.effective_at=t.revision_at
JOIN task prior ON prior.schedule_id=t.schedule_id AND prior.scheduled_at<t.scheduled_at
WHERE json_extract(r.workflow,'$.overlap')='serial'
  AND prior.cancelled_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM task_event e WHERE e.task_id=prior.id AND e.kind='complete')
  AND (EXISTS (SELECT 1 FROM task_event e WHERE e.task_id=prior.id)
    OR EXISTS (SELECT 1 FROM task_candidate c WHERE c.task_id=prior.id));
--> statement-breakpoint
CREATE TRIGGER schedule_step_immutable BEFORE UPDATE OF parent_id,flow_step ON task
WHEN NEW.flow_step IS NOT OLD.flow_step OR (OLD.flow_step IS NOT NULL AND NEW.parent_id IS NOT OLD.parent_id)
BEGIN
  SELECT RAISE(ABORT, 'invalid task transition');
END;
--> statement-breakpoint
CREATE TRIGGER schedule_step_next AFTER INSERT ON task_event
WHEN NEW.kind IN ('claim','complete')
BEGIN
  INSERT INTO task(id,board_id,project_id,parent_id,flow_step,title,description,created_at,created_by,assigned_agent_id)
  SELECT lower(hex(randomblob(16))),p.board_id,p.project_id,p.id,step.key,step.value,p.description,
    NEW.occurred_at,NEW.agent_id,pilot.agent_id
  FROM task current
  JOIN task p ON p.id=CASE WHEN NEW.kind='claim' THEN current.id ELSE current.parent_id END
  JOIN task_event pilot ON pilot.task_id=p.id AND pilot.sequence=1
  JOIN schedule_revision r ON r.schedule_id=p.schedule_id AND r.effective_at=p.revision_at
  JOIN json_each(r.workflow,'$.steps') step
    ON step.key=CASE WHEN NEW.kind='claim' THEN 0 ELSE current.flow_step+1 END
  WHERE current.id=NEW.task_id;
END;
