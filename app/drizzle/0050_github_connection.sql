CREATE TABLE `github_connection` (
	`user_id` text PRIMARY KEY NOT NULL,
	`github_id` integer,
	`login` text,
	`credential` text,
	`state_hash` text,
	`state_until` integer,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "github_identity" CHECK((
    "github_connection"."github_id" IS NULL AND "github_connection"."login" IS NULL AND "github_connection"."credential" IS NULL
  ) OR (
    "github_connection"."github_id" IS NOT NULL AND "github_connection"."login" IS NOT NULL AND "github_connection"."credential" IS NOT NULL
  ))
);
