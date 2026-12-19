ALTER TABLE `task_event` ADD `question_type` text;--> statement-breakpoint
ALTER TABLE `task_event` ADD `permission_decision` text;--> statement-breakpoint
CREATE TRIGGER question_type_guard BEFORE INSERT ON task_event
WHEN NEW.question_type IS NOT NULL
BEGIN
  SELECT CASE WHEN NEW.kind <> 'question'
    OR NEW.question_type NOT IN ('review','permission','choice','text')
    OR (NEW.review_required = 1 AND NEW.question_type <> 'review')
    OR (NEW.question_type = 'choice' AND coalesce(json_array_length(NEW.reply_options),0) < 2)
    OR (NEW.question_type <> 'choice' AND NEW.reply_options IS NOT NULL)
    THEN RAISE(ABORT, 'invalid question type') END;
END;
--> statement-breakpoint
CREATE TRIGGER typed_reply_guard BEFORE INSERT ON task_event
WHEN NEW.kind = 'reply' OR NEW.permission_decision IS NOT NULL
BEGIN
  SELECT CASE WHEN NEW.kind <> 'reply' OR NEW.permission_decision NOT IN ('allow','deny')
    OR NOT EXISTS (
      SELECT 1 FROM task_event q WHERE q.id = NEW.question_id AND q.task_id = NEW.task_id
        AND q.kind = 'question'
        AND (NEW.permission_decision IS NOT NULL) = (coalesce(q.question_type,'') = 'permission')
        AND (q.question_type IS NULL OR (NEW.review_decision IS NOT NULL) = (q.question_type = 'review'))
    ) THEN RAISE(ABORT, 'invalid typed reply') END;
END;
