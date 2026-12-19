ALTER TABLE `task_event` ADD `review_required` integer DEFAULT false NOT NULL;--> statement-breakpoint
CREATE VIEW completion_review AS
SELECT s.task_id, s.version, q.id AS question_id
FROM task_state s
JOIN board b ON b.id = s.board_id
JOIN task_event resume ON resume.id = s.latest_event_id
JOIN task_event reply ON reply.task_id = s.task_id AND reply.sequence = s.version - 1
JOIN task_event q ON q.task_id = s.task_id AND q.sequence = s.version - 2
WHERE resume.kind = 'resume' AND resume.sequence = s.version
  AND resume.agent_id = s.assignee_id AND q.agent_id = s.assignee_id
  AND reply.kind = 'reply' AND reply.review_decision = 'approve' AND reply.user_id = b.owner_id
  AND reply.question_id = q.id AND q.kind = 'question' AND q.review_required = 1;
--> statement-breakpoint
CREATE TRIGGER completion_review_marker_guard BEFORE INSERT ON task_event
WHEN NEW.review_required NOT IN (0, 1) OR (NEW.review_required = 1 AND NEW.kind <> 'question')
BEGIN
  SELECT RAISE(ABORT, 'invalid result review marker');
END;
--> statement-breakpoint
CREATE TRIGGER completion_review_guard BEFORE INSERT ON task_event
WHEN NEW.kind = 'complete' AND EXISTS (
  SELECT 1 FROM task_event q WHERE q.task_id = NEW.task_id AND q.review_required = 1
)
BEGIN
  SELECT RAISE(ABORT, 'result review required') WHERE NOT EXISTS (
    SELECT 1 FROM completion_review r
    JOIN task_event q ON q.id = r.question_id
    WHERE r.task_id = NEW.task_id AND r.version = NEW.sequence - 1
      AND NEW.body IS q.body AND NEW.structured_report IS q.structured_report
      AND NEW.artifact_url IS NULL
  );
END;
