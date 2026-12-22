CREATE TABLE `board_ai_usage` (
	`board_id` text NOT NULL,
	`month` text NOT NULL,
	`used_count` integer DEFAULT 0 NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`board_id`, `month`),
	FOREIGN KEY (`board_id`) REFERENCES `board`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "board_ai_usage_month" CHECK(length("board_ai_usage"."month") = 7 AND "board_ai_usage"."month" GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]' AND CAST(substr("board_ai_usage"."month", 6, 2) AS INTEGER) BETWEEN 1 AND 12),
	CONSTRAINT "board_ai_usage_count" CHECK(typeof("board_ai_usage"."used_count") = 'integer' AND "board_ai_usage"."used_count" >= 0)
);
--> statement-breakpoint
CREATE TABLE `board_plan` (
	`board_id` text PRIMARY KEY NOT NULL,
	`plan_id` text DEFAULT 'free' NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`board_id`) REFERENCES `board`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "board_plan_id" CHECK("board_plan"."plan_id" IN ('free', 'pro'))
);
