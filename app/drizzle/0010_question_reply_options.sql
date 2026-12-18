ALTER TABLE `task_event` ADD `reply_options` text;--> statement-breakpoint
-- Historical events are immutable. Only questions can carry an option list.
CREATE TRIGGER question_reply_options_guard BEFORE INSERT ON task_event
WHEN NEW.reply_options IS NOT NULL
BEGIN
  SELECT CASE WHEN NEW.kind <> 'question'
    OR NOT json_valid(NEW.reply_options)
    OR json_type(NEW.reply_options) <> 'array'
    OR json_array_length(NEW.reply_options) NOT BETWEEN 1 AND 4
    OR EXISTS (SELECT 1 FROM json_each(NEW.reply_options)
               WHERE type <> 'text' OR length(trim(value)) NOT BETWEEN 1 AND 80)
    THEN RAISE(ABORT, 'invalid reply options') END;
END;
