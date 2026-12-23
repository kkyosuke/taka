CREATE TABLE `board_billing` (
	`board_id` text PRIMARY KEY NOT NULL,
	`stripe_customer_id` text,
	`stripe_subscription_id` text,
	`stripe_price_id` text,
	`subscription_status` text,
	`current_period_end` integer,
	`cancel_at_period_end` integer DEFAULT false NOT NULL,
	`last_event_created` integer DEFAULT 0 NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`board_id`) REFERENCES `board`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "board_billing_status" CHECK("board_billing"."subscription_status" IS NULL OR "board_billing"."subscription_status" IN ('incomplete','incomplete_expired','trialing','active','past_due','canceled','unpaid','paused')),
	CONSTRAINT "board_billing_cancel" CHECK("board_billing"."cancel_at_period_end" IN (0, 1)),
	CONSTRAINT "board_billing_event_created" CHECK(typeof("board_billing"."last_event_created") = 'integer' AND "board_billing"."last_event_created" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `board_billing_customer_uidx` ON `board_billing` (`stripe_customer_id`) WHERE "board_billing"."stripe_customer_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `board_billing_subscription_uidx` ON `board_billing` (`stripe_subscription_id`) WHERE "board_billing"."stripe_subscription_id" IS NOT NULL;--> statement-breakpoint
CREATE TABLE `stripe_webhook_event` (
	`event_id` text PRIMARY KEY NOT NULL,
	`event_type` text NOT NULL,
	`received_at` integer NOT NULL
);
