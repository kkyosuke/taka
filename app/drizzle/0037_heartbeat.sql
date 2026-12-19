CREATE TABLE `heartbeat` (
	`job` text PRIMARY KEY NOT NULL,
	`seen` integer NOT NULL,
	`success` integer,
	`processed` integer NOT NULL,
	`failures` integer NOT NULL,
	`pending` integer NOT NULL,
	CONSTRAINT "heartbeat_count" CHECK("heartbeat"."processed">=0 AND "heartbeat"."failures">=0)
);
