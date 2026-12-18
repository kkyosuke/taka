CREATE TABLE `task_attachment` (
	`id` text PRIMARY KEY NOT NULL,
	`board_id` text NOT NULL,
	`task_id` text NOT NULL,
	`name` text NOT NULL,
	`media` text NOT NULL,
	`size` integer NOT NULL,
	`preview` text NOT NULL,
	FOREIGN KEY (`board_id`,`task_id`) REFERENCES `task`(`board_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "task_attachment_name" CHECK(length(trim("task_attachment"."name")) BETWEEN 1 AND 160),
	CONSTRAINT "task_attachment_media" CHECK("task_attachment"."media" IN ('image/png', 'image/jpeg', 'text/html')),
	CONSTRAINT "task_attachment_size" CHECK("task_attachment"."size" BETWEEN 1 AND 524288 AND length("task_attachment"."preview") = (("task_attachment"."size" + 2) / 3) * 4)
);
--> statement-breakpoint
CREATE INDEX `task_attachment_board_task_id_idx` ON `task_attachment` (`board_id`,`task_id`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `task_board_id_uidx` ON `task` (`board_id`,`id`);