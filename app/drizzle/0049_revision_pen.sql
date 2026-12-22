CREATE TABLE `__new_revision_image` (
	`reply_id` text PRIMARY KEY NOT NULL,
	`attachment_id` text NOT NULL,
	`marks` text NOT NULL,
	FOREIGN KEY (`reply_id`) REFERENCES `task_event`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`attachment_id`) REFERENCES `task_attachment`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "revision_image_marks" CHECK(json_valid("marks")
      AND json_type("marks", '$.circles') IS 'array'
      AND json_array_length("marks", '$.circles') <= 20
      AND coalesce(json_type("marks", '$.strokes'), 'array') = 'array'
      AND coalesce(json_array_length("marks", '$.strokes'), 0) <= 64
      AND (json_array_length("marks", '$.circles') > 0 OR coalesce(json_array_length("marks", '$.strokes'), 0) > 0))
);
--> statement-breakpoint
INSERT INTO `__new_revision_image`("reply_id", "attachment_id", "marks") SELECT "reply_id", "attachment_id", "marks" FROM `revision_image`;--> statement-breakpoint
DROP TABLE `revision_image`;--> statement-breakpoint
ALTER TABLE `__new_revision_image` RENAME TO `revision_image`;--> statement-breakpoint
CREATE INDEX `revision_image_attachment_idx` ON `revision_image` (`attachment_id`);
--> statement-breakpoint
-- Recheck inside the same batch as the reply, after any storage reads.
CREATE TRIGGER validate_revision_image BEFORE INSERT ON revision_image
WHEN NOT EXISTS (
  SELECT 1 FROM task_event e
  JOIN task_attachment a ON a.task_id=e.task_id
  WHERE e.id=NEW.reply_id AND e.kind='reply' AND e.review_decision='request_changes'
    AND a.id=NEW.attachment_id AND a.shared=1 AND a.submitted_by IS NOT NULL
    AND a.media IN ('image/png','image/jpeg')
)
BEGIN
  SELECT RAISE(ABORT, 'invalid task transition: revision image');
END;
