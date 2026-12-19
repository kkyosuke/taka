CREATE TABLE `attachment_cleanup` (
	`object_key` text PRIMARY KEY NOT NULL,
	`staged` integer DEFAULT false NOT NULL,
	`due_at` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE INDEX `attachment_cleanup_due` ON `attachment_cleanup` (`due_at`);--> statement-breakpoint
CREATE TABLE `__new_task_attachment` (
	`id` text PRIMARY KEY NOT NULL,
	`board_id` text NOT NULL,
	`task_id` text NOT NULL,
	`shared` integer DEFAULT false NOT NULL,
	`submitted_by` text,
	`submitted_at` integer,
	`name` text NOT NULL,
	`media` text NOT NULL,
	`size` integer NOT NULL,
	`preview` text,
	`object_key` text,
	`sha256` text,
	`migrate_after` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`board_id`,`task_id`) REFERENCES `task`(`board_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "task_attachment_name" CHECK(length(trim("name")) BETWEEN 1 AND 160),
	CONSTRAINT "task_attachment_media" CHECK("media" IN ('image/png', 'image/jpeg', 'text/html')),
	CONSTRAINT "task_attachment_size" CHECK("size" BETWEEN 1 AND 524288),
	CONSTRAINT "task_attachment_storage" CHECK(
    ("preview" IS NOT NULL AND length("preview") = (("size" + 2) / 3) * 4
      AND "object_key" IS NULL AND "sha256" IS NULL)
    OR ("preview" IS NULL AND "object_key" IS NOT NULL AND "object_key" GLOB 'attachments/?*'
      AND "sha256" IS NOT NULL AND length("sha256") = 64))
);
--> statement-breakpoint
INSERT INTO `__new_task_attachment`("id", "board_id", "task_id", "shared", "submitted_by", "submitted_at", "name", "media", "size", "preview") SELECT "id", "board_id", "task_id", "shared", "submitted_by", "submitted_at", "name", "media", "size", "preview" FROM `task_attachment`;--> statement-breakpoint
DROP TABLE `task_attachment`;--> statement-breakpoint
ALTER TABLE `__new_task_attachment` RENAME TO `task_attachment`;--> statement-breakpoint
CREATE INDEX `task_attachment_board_task_id_idx` ON `task_attachment` (`board_id`,`task_id`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `task_attachment_object` ON `task_attachment` (`object_key`) WHERE object_key IS NOT NULL;--> statement-breakpoint
CREATE INDEX `task_attachment_migration` ON `task_attachment` (`migrate_after`,`id`) WHERE object_key IS NULL;
--> statement-breakpoint
-- Publishing a new object and retiring its cleanup reservation are one D1 write.
-- Cleanup claims expired reservations by clearing staged before contacting R2.
CREATE TRIGGER attachment_published AFTER INSERT ON task_attachment
WHEN NEW.object_key IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'missing attachment reservation') WHERE NOT EXISTS
    (SELECT 1 FROM attachment_cleanup WHERE object_key=NEW.object_key AND staged=1);
  DELETE FROM attachment_cleanup WHERE object_key=NEW.object_key;
END;
--> statement-breakpoint
CREATE TRIGGER attachment_migrated AFTER UPDATE OF object_key, preview, sha256 ON task_attachment
BEGIN
  SELECT RAISE(ABORT, 'invalid attachment migration') WHERE OLD.object_key IS NOT NULL OR NOT EXISTS
    (SELECT 1 FROM attachment_cleanup WHERE object_key=NEW.object_key AND staged=1);
  DELETE FROM attachment_cleanup WHERE object_key=NEW.object_key;
END;
--> statement-breakpoint
-- Covers direct removal and a cascading task deletion, even if R2 is unavailable.
CREATE TRIGGER attachment_deleted AFTER DELETE ON task_attachment
WHEN OLD.object_key IS NOT NULL
BEGIN
  INSERT INTO attachment_cleanup(object_key) VALUES(OLD.object_key);
END;
