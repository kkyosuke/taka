ALTER TABLE `task_event` ADD `review_decision` text;--> statement-breakpoint
-- Structured decisions are an optional attribute of human reply events only.
CREATE TRIGGER event_review_decision_guard BEFORE INSERT ON task_event
WHEN NEW.review_decision IS NOT NULL
BEGIN
  SELECT CASE WHEN NEW.kind <> 'reply' OR NEW.review_decision NOT IN ('approve', 'request_changes')
    THEN RAISE(ABORT, 'invalid review decision') END;
END;
