CREATE TABLE `hayate_chat_consent` (
	`user_id` text PRIMARY KEY NOT NULL,
	`version` integer NOT NULL,
	`accepted_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "hayate_chat_version" CHECK(typeof("hayate_chat_consent"."version")='integer' and "hayate_chat_consent"."version">0),
	CONSTRAINT "hayate_chat_time" CHECK("hayate_chat_consent"."accepted_at">0)
);
