-- Only inherit when no assignee was specified. Deleted targets leave the step unassigned.
DROP TRIGGER schedule_step_next;
--> statement-breakpoint
CREATE TRIGGER schedule_step_next AFTER INSERT ON task_event
WHEN NEW.kind IN ('claim','complete')
BEGIN
  INSERT INTO task(id,board_id,project_id,parent_id,flow_step,title,description,created_at,created_by,assigned_agent_id)
  SELECT lower(hex(randomblob(16))),p.board_id,p.project_id,p.id,step.key,step.value,p.description,
    NEW.occurred_at,NEW.agent_id,
    CASE WHEN target.value IS NULL THEN pilot.agent_id ELSE selected.id END
  FROM task current
  JOIN task p ON p.id=CASE WHEN NEW.kind='claim' THEN current.id ELSE current.parent_id END
  JOIN task_event pilot ON pilot.task_id=p.id AND pilot.sequence=1
  JOIN schedule_revision r ON r.schedule_id=p.schedule_id AND r.effective_at=p.revision_at
  JOIN json_each(r.workflow,'$.steps') step
    ON step.key=CASE WHEN NEW.kind='claim' THEN 0 ELSE current.flow_step+1 END
  LEFT JOIN json_each(r.workflow,'$.step_agent_ids') target ON target.key=step.key
  LEFT JOIN agent selected ON selected.id=target.value AND selected.board_id=p.board_id
    AND selected.disabled_at IS NULL AND selected.source_agent_id IS NULL
  WHERE current.id=NEW.task_id;
END;
