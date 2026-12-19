CREATE TABLE `support_inquiry` (
	`user_id` text NOT NULL,
	`id` text NOT NULL,
	`subject` text NOT NULL,
	`body` text NOT NULL,
	`received_at` integer NOT NULL,
	PRIMARY KEY(`user_id`, `id`),
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `support_inquiry_user_time_idx` ON `support_inquiry` (`user_id`,`received_at`);--> statement-breakpoint
CREATE INDEX `support_inquiry_receipt_idx` ON `support_inquiry` (`received_at`,`user_id`,`id`);