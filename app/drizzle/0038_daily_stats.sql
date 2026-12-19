CREATE TABLE `daily_stat` (
	`day` integer NOT NULL,
	`channel` text NOT NULL,
	`version` text NOT NULL,
	`result` text NOT NULL,
	`band` integer NOT NULL,
	`n` integer NOT NULL,
	`measured` integer DEFAULT 0 NOT NULL,
	`input` integer DEFAULT 0 NOT NULL,
	`output` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`day`, `channel`, `version`, `result`, `band`),
	CONSTRAINT "daily_count" CHECK("daily_stat"."n">0 AND "daily_stat"."measured" BETWEEN 0 AND "daily_stat"."n")
);
--> statement-breakpoint
CREATE TABLE `signal_receipt` (
	`digest` text PRIMARY KEY NOT NULL,
	`window` text NOT NULL,
	`expires` integer NOT NULL,
	`ordinal` integer NOT NULL,
	CONSTRAINT "signal_rate" CHECK("signal_receipt"."ordinal" BETWEEN 1 AND 60)
);
--> statement-breakpoint
CREATE INDEX `signal_expiry` ON `signal_receipt` (`expires`);--> statement-breakpoint
CREATE INDEX `signal_window` ON `signal_receipt` (`window`);