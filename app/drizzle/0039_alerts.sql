CREATE TABLE `http_minute` (
	`minute` integer NOT NULL,
	`operation` text NOT NULL,
	`total` integer NOT NULL,
	`errors` integer NOT NULL,
	`trailing` integer NOT NULL,
	`reason` text,
	`last_ok` integer,
	PRIMARY KEY(`minute`, `operation`),
	CONSTRAINT "http_minute_counts" CHECK("http_minute"."trailing" BETWEEN 0 AND "http_minute"."errors" AND "http_minute"."errors" BETWEEN 0 AND "http_minute"."total")
);
--> statement-breakpoint
CREATE TABLE `incident` (
	`operation` text PRIMARY KEY NOT NULL,
	`opened` integer NOT NULL,
	`changed` integer NOT NULL,
	`recovered` integer,
	`reason` text NOT NULL,
	`total` integer,
	`errors` integer
);
