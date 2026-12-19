CREATE TABLE `diagnostic` (
	`id` text PRIMARY KEY NOT NULL,
	`at` integer NOT NULL,
	`environment` text NOT NULL,
	`release` text NOT NULL,
	`operation` text NOT NULL,
	`stage` text NOT NULL,
	`reason` text NOT NULL,
	`upstream` integer,
	`elapsed` integer NOT NULL,
	`board_ms` integer,
	`gateway_ms` integer,
	FOREIGN KEY (`id`) REFERENCES `system_log`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "diagnostic_bound" CHECK("diagnostic"."elapsed">=0 and ("diagnostic"."upstream" is null or "diagnostic"."upstream" between 100 and 599))
);
--> statement-breakpoint
CREATE INDEX `diagnostic_time` ON `diagnostic` (`at`);