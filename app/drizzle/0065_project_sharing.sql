CREATE TABLE `project_member` (
	`project_id` text NOT NULL,
	`board_id` text NOT NULL,
	`user_id` text NOT NULL,
	`role` text NOT NULL,
	`invited_by` text,
	`joined_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`project_id`, `user_id`),
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`invited_by`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`board_id`,`project_id`) REFERENCES `project`(`board_id`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "project_member_role" CHECK("project_member"."role" IN ('admin','editor','viewer')),
	CONSTRAINT "project_member_timestamps" CHECK(typeof("project_member"."joined_at") = 'integer' AND typeof("project_member"."updated_at") = 'integer' AND "project_member"."updated_at" >= "project_member"."joined_at")
);
--> statement-breakpoint
CREATE INDEX `project_member_user_idx` ON `project_member` (`user_id`,`project_id`);--> statement-breakpoint
CREATE INDEX `project_member_board_project_idx` ON `project_member` (`board_id`,`project_id`);--> statement-breakpoint
CREATE TABLE `project_invitation` (
	`id` text PRIMARY KEY NOT NULL,
	`board_id` text NOT NULL,
	`project_id` text NOT NULL,
	`email` text NOT NULL,
	`role` text NOT NULL,
	`token_hash` text NOT NULL,
	`invited_by` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`accepted_at` integer,
	`accepted_by` text,
	`revoked_at` integer,
	FOREIGN KEY (`invited_by`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`accepted_by`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`board_id`,`project_id`) REFERENCES `project`(`board_id`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "project_invitation_role" CHECK("project_invitation"."role" IN ('admin','editor','viewer')),
	CONSTRAINT "project_invitation_hash" CHECK(length("project_invitation"."token_hash") = 64 AND "project_invitation"."token_hash" NOT GLOB '*[^0-9a-f]*'),
	CONSTRAINT "project_invitation_email" CHECK(length(trim("project_invitation"."email")) BETWEEN 3 AND 254 AND "project_invitation"."email" = lower(trim("project_invitation"."email")) AND instr("project_invitation"."email", '@') > 1),
	CONSTRAINT "project_invitation_expiry" CHECK("project_invitation"."expires_at" > "project_invitation"."created_at"),
	CONSTRAINT "project_invitation_state" CHECK(NOT ("project_invitation"."accepted_at" IS NOT NULL AND "project_invitation"."revoked_at" IS NOT NULL) AND (("project_invitation"."accepted_at" IS NULL) = ("project_invitation"."accepted_by" IS NULL)))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `project_invitation_token_hash_unique` ON `project_invitation` (`token_hash`);--> statement-breakpoint
CREATE INDEX `project_invitation_project_idx` ON `project_invitation` (`project_id`,`created_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `project_invitation_active_email_uidx` ON `project_invitation` (`project_id`,`email`) WHERE "project_invitation"."accepted_at" IS NULL AND "project_invitation"."revoked_at" IS NULL;--> statement-breakpoint
CREATE TABLE `project_invite_link` (
	`id` text PRIMARY KEY NOT NULL,
	`board_id` text NOT NULL,
	`project_id` text NOT NULL,
	`role` text NOT NULL,
	`token_hash` text NOT NULL,
	`created_by` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`max_uses` integer,
	`use_count` integer DEFAULT 0 NOT NULL,
	`revoked_at` integer,
	FOREIGN KEY (`created_by`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`board_id`,`project_id`) REFERENCES `project`(`board_id`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "project_invite_link_role" CHECK("project_invite_link"."role" IN ('admin','editor','viewer')),
	CONSTRAINT "project_invite_link_hash" CHECK(length("project_invite_link"."token_hash") = 64 AND "project_invite_link"."token_hash" NOT GLOB '*[^0-9a-f]*'),
	CONSTRAINT "project_invite_link_expiry" CHECK("project_invite_link"."expires_at" > "project_invite_link"."created_at"),
	CONSTRAINT "project_invite_link_uses" CHECK(typeof("project_invite_link"."use_count") = 'integer' AND "project_invite_link"."use_count" >= 0 AND ("project_invite_link"."max_uses" IS NULL OR (typeof("project_invite_link"."max_uses") = 'integer' AND "project_invite_link"."max_uses" BETWEEN 1 AND 100 AND "project_invite_link"."use_count" <= "project_invite_link"."max_uses")))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `project_invite_link_token_hash_unique` ON `project_invite_link` (`token_hash`);--> statement-breakpoint
CREATE INDEX `project_invite_link_project_idx` ON `project_invite_link` (`project_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `project_member_preference` (
	`project_id` text NOT NULL,
	`board_id` text NOT NULL,
	`user_id` text NOT NULL,
	`show_in_todo` integer DEFAULT 1 NOT NULL,
	`email_enabled` integer DEFAULT 1 NOT NULL,
	`push_enabled` integer DEFAULT 1 NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`project_id`, `user_id`),
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`board_id`,`project_id`) REFERENCES `project`(`board_id`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "project_pref_todo" CHECK("project_member_preference"."show_in_todo" IN (0, 1)),
	CONSTRAINT "project_pref_email" CHECK("project_member_preference"."email_enabled" IN (0, 1)),
	CONSTRAINT "project_pref_push" CHECK("project_member_preference"."push_enabled" IN (0, 1)),
	CONSTRAINT "project_pref_updated" CHECK(typeof("project_member_preference"."updated_at") = 'integer' AND "project_member_preference"."updated_at" >= 0)
);
--> statement-breakpoint
CREATE INDEX `project_member_preference_user_idx` ON `project_member_preference` (`user_id`,`project_id`);
