-- An INSERT is the whole state transition. The server supplies identity and UTC time.
CREATE TRIGGER validate_task_event BEFORE INSERT ON task_event
BEGIN
  SELECT RAISE(ABORT, 'invalid task transition') WHERE NOT EXISTS (
    SELECT 1 FROM task_state s
    JOIN board b ON b.id = s.board_id
    WHERE s.task_id = NEW.task_id
      AND NEW.sequence = s.version + 1
      AND NEW.occurred_at >= s.updated_at
      AND NOT EXISTS (SELECT 1 FROM user_restriction WHERE user_id = b.owner_id)
      AND (
        (NEW.kind = 'reply' AND NEW.user_id = b.owner_id
          AND s.latest_kind = 'question' AND NEW.question_id = s.latest_event_id)
        OR (
          EXISTS (SELECT 1 FROM agent a WHERE a.id = NEW.agent_id
            AND a.board_id = b.id AND a.disabled_at IS NULL)
          AND (
            (NEW.kind = 'claim' AND EXISTS (
              SELECT 1 FROM task_candidate c WHERE c.task_id = s.task_id
                AND (c.scheduled_at IS NULL OR c.scheduled_at <= NEW.occurred_at)
            ))
            OR (s.assignee_id = NEW.agent_id AND (
              (s.status = 'in_progress' AND NEW.kind IN ('progress','question','complete'))
              OR (s.latest_kind = 'reply' AND NEW.kind = 'resume')
            ))
          )
        )
      )
  );
END;
--> statement-breakpoint
CREATE TRIGGER task_event_no_update BEFORE UPDATE ON task_event
BEGIN
  SELECT RAISE(ABORT, 'append only task history');
END;
--> statement-breakpoint
CREATE TRIGGER task_event_no_delete BEFORE DELETE ON task_event
BEGIN
  SELECT RAISE(ABORT, 'append only task history');
END;
--> statement-breakpoint
-- A batch may refresh the same slot, but must not move it or rewrite started work.
CREATE TRIGGER task_origin BEFORE UPDATE ON task
WHEN NEW.id <> OLD.id OR NEW.board_id <> OLD.board_id OR NEW.created_at <> OLD.created_at
  OR NEW.created_by IS NOT OLD.created_by OR NEW.schedule_id IS NOT OLD.schedule_id
  OR NEW.scheduled_at IS NOT OLD.scheduled_at
  OR (NEW.revision_at IS NOT OLD.revision_at AND (
    NEW.revision_at < OLD.revision_at OR EXISTS (SELECT 1 FROM task_event WHERE task_id = OLD.id)
  ))
BEGIN
  SELECT RAISE(ABORT, 'immutable task origin');
END;
--> statement-breakpoint
CREATE TRIGGER revision_append BEFORE INSERT ON schedule_revision
WHEN NEW.effective_at < (SELECT created_at FROM schedule WHERE id = NEW.schedule_id)
  OR EXISTS (SELECT 1 FROM schedule_revision WHERE schedule_id = NEW.schedule_id
    AND effective_at >= NEW.effective_at)
BEGIN
  SELECT RAISE(ABORT, 'invalid revision order');
END;
--> statement-breakpoint
CREATE TRIGGER revision_no_update BEFORE UPDATE ON schedule_revision
BEGIN
  SELECT RAISE(ABORT, 'append only schedule history');
END;
--> statement-breakpoint
CREATE TRIGGER revision_no_delete BEFORE DELETE ON schedule_revision
BEGIN
  SELECT RAISE(ABORT, 'append only schedule history');
END;
--> statement-breakpoint
CREATE TRIGGER agent_board_immutable BEFORE UPDATE OF board_id ON agent
WHEN NEW.board_id <> OLD.board_id
BEGIN
  SELECT RAISE(ABORT, 'agent cannot move between boards');
END;
--> statement-breakpoint
CREATE TRIGGER board_owner_immutable BEFORE UPDATE OF owner_id ON board
WHEN NEW.owner_id <> OLD.owner_id
BEGIN
  SELECT RAISE(ABORT, 'board owner cannot change');
END;
