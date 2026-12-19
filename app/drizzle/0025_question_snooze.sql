CREATE TABLE `task_snooze` (
	`question_id` text PRIMARY KEY NOT NULL,
	`until` integer NOT NULL,
	FOREIGN KEY (`question_id`) REFERENCES `task_event`(`id`) ON UPDATE no action ON DELETE cascade
);
