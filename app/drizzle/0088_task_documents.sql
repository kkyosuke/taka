-- 100% additive table for extended document attachments/artifacts (Markdown, CSV, plain text up to 512 KiB; PDF up to 5 MiB).
CREATE TABLE `task_document` (
	`id` text PRIMARY KEY NOT NULL,
	`board_id` text NOT NULL,
	`task_id` text NOT NULL,
	`shared` integer DEFAULT false NOT NULL,
	`delete_only` integer DEFAULT false NOT NULL,
	`submitted_by` text,
	`submitted_at` integer,
	`name` text NOT NULL,
	`media` text NOT NULL,
	`size` integer NOT NULL,
	`object_key` text NOT NULL,
	`sha256` text NOT NULL,
	FOREIGN KEY (`board_id`,`task_id`) REFERENCES `task`(`board_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "task_document_name" CHECK(length(trim("name")) BETWEEN 1 AND 160),
	CONSTRAINT "task_document_media" CHECK("media" IN ('text/markdown', 'text/csv', 'text/plain', 'application/pdf')),
	CONSTRAINT "task_document_size" CHECK(("media" = 'application/pdf' AND "size" BETWEEN 1 AND 5242880) OR ("media" <> 'application/pdf' AND "size" BETWEEN 1 AND 524288)),
	CONSTRAINT "task_document_storage" CHECK("object_key" GLOB 'attachments/?*' AND length("sha256") = 64)
);--> statement-breakpoint
CREATE INDEX `task_document_board_task_id_idx` ON `task_document` (`board_id`,`task_id`,`id`);--> statement-breakpoint
CREATE INDEX `task_document_board_size_idx` ON `task_document` (`board_id`,`size`);--> statement-breakpoint
CREATE INDEX `task_document_artifacts_idx` ON `task_document` (`board_id`,`task_id`,`submitted_at` DESC,`id` DESC) WHERE submitted_by IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `task_document_object` ON `task_document` (`object_key`);
