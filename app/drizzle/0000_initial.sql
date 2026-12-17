CREATE TABLE `account` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`account_id` text NOT NULL,
	`provider_id` text NOT NULL,
	`access_token` text,
	`refresh_token` text,
	`id_token` text,
	`access_token_expires_at` integer,
	`refresh_token_expires_at` integer,
	`scope` text,
	`password` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `account_user_idx` ON `account` (`user_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `account_provider_uidx` ON `account` (`provider_id`,`account_id`);--> statement-breakpoint
CREATE TABLE `passkey` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`name` text,
	`public_key` text NOT NULL,
	`credential_id` text NOT NULL,
	`counter` integer NOT NULL,
	`device_type` text NOT NULL,
	`backed_up` integer NOT NULL,
	`transports` text,
	`created_at` integer,
	`aaguid` text,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `passkey_credential_id_unique` ON `passkey` (`credential_id`);--> statement-breakpoint
CREATE INDEX `passkey_user_idx` ON `passkey` (`user_id`);--> statement-breakpoint
CREATE TABLE `rate_limit` (
	`id` text PRIMARY KEY NOT NULL,
	`key` text NOT NULL,
	`count` integer NOT NULL,
	`last_request` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `rate_limit_key_unique` ON `rate_limit` (`key`);--> statement-breakpoint
CREATE TABLE `session` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`token` text NOT NULL,
	`expires_at` integer NOT NULL,
	`ip_address` text,
	`user_agent` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `session_token_unique` ON `session` (`token`);--> statement-breakpoint
CREATE INDEX `session_user_idx` ON `session` (`user_id`);--> statement-breakpoint
CREATE TABLE `user` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`email` text NOT NULL,
	`email_verified` integer DEFAULT false NOT NULL,
	`image` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `user_email_unique` ON `user` (`email`);--> statement-breakpoint
CREATE TABLE `verification` (
	`id` text PRIMARY KEY NOT NULL,
	`identifier` text NOT NULL,
	`value` text NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `verification_identifier_idx` ON `verification` (`identifier`);--> statement-breakpoint
CREATE TABLE `agent` (
	`id` text PRIMARY KEY NOT NULL,
	`board_id` text NOT NULL,
	`name` text NOT NULL,
	`created_at` integer NOT NULL,
	`disabled_at` integer,
	FOREIGN KEY (`board_id`) REFERENCES `board`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "agent_name" CHECK(length(trim("agent"."name")) > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_board_id_uidx` ON `agent` (`board_id`,`id`);--> statement-breakpoint
CREATE TABLE `agent_credential` (
	`id` text PRIMARY KEY NOT NULL,
	`agent_id` text NOT NULL,
	`token_hash` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`last_used_at` integer,
	`revoked_at` integer,
	FOREIGN KEY (`agent_id`) REFERENCES `agent`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "credential_hash" CHECK(length("agent_credential"."token_hash") = 64 AND "agent_credential"."token_hash" NOT GLOB '*[^0-9a-f]*'),
	CONSTRAINT "credential_expiry" CHECK("agent_credential"."expires_at" > "agent_credential"."created_at")
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_credential_token_hash_unique` ON `agent_credential` (`token_hash`);--> statement-breakpoint
CREATE INDEX `credential_agent_idx` ON `agent_credential` (`agent_id`);--> statement-breakpoint
CREATE TABLE `board` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`owner_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `board_owner_id_unique` ON `board` (`owner_id`);--> statement-breakpoint
CREATE TABLE `project` (
	`id` text PRIMARY KEY NOT NULL,
	`board_id` text NOT NULL,
	`name` text NOT NULL,
	`color` text NOT NULL,
	`created_at` integer NOT NULL,
	`archived_at` integer,
	FOREIGN KEY (`board_id`) REFERENCES `board`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "project_name" CHECK(length(trim("project"."name")) > 0),
	CONSTRAINT "project_hex" CHECK(length("project"."color") = 7 AND substr("project"."color",1,1) = '#' AND substr("project"."color",2) NOT GLOB '*[^0-9a-fA-F]*')
);
--> statement-breakpoint
CREATE UNIQUE INDEX `project_board_id_uidx` ON `project` (`board_id`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `project_active_name_uidx` ON `project` (`board_id`,`name`) WHERE "project"."archived_at" IS NULL;--> statement-breakpoint
CREATE TABLE `announcement` (
	`id` text PRIMARY KEY NOT NULL,
	`author_id` text NOT NULL,
	`category` text NOT NULL,
	`title` text NOT NULL,
	`body` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`published_at` integer,
	FOREIGN KEY (`author_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "announcement_category" CHECK("announcement"."category" IN ('maintenance','feature','news')),
	CONSTRAINT "announcement_text" CHECK(length(trim("announcement"."title")) BETWEEN 1 AND 80 AND length(trim("announcement"."body")) BETWEEN 1 AND 2000)
);
--> statement-breakpoint
CREATE INDEX `announcement_published_idx` ON `announcement` (`published_at`);--> statement-breakpoint
CREATE TABLE `notification_preference` (
	`user_id` text NOT NULL,
	`topic` text NOT NULL,
	`enabled` integer NOT NULL,
	PRIMARY KEY(`user_id`, `topic`),
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "notification_topic" CHECK("notification_preference"."topic" IN ('question','completion','schedule_start','announcement')),
	CONSTRAINT "notification_enabled" CHECK("notification_preference"."enabled" IN (0,1))
);
--> statement-breakpoint
CREATE TABLE `operator` (
	`user_id` text PRIMARY KEY NOT NULL,
	`role` text NOT NULL,
	`granted_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "operator_role" CHECK("operator"."role" IN ('admin','editor','viewer'))
);
--> statement-breakpoint
CREATE TABLE `system_log` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`code` text NOT NULL,
	`actor_id` text,
	`target_type` text,
	`target_id` text,
	`occurred_at` integer NOT NULL,
	FOREIGN KEY (`actor_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "log_kind" CHECK("system_log"."kind" IN ('api_error','auth_error','audit')),
	CONSTRAINT "log_target" CHECK(("system_log"."target_type" IS NULL) = ("system_log"."target_id" IS NULL)),
	CONSTRAINT "audit_actor" CHECK("system_log"."kind" <> 'audit' OR "system_log"."actor_id" IS NOT NULL)
);
--> statement-breakpoint
CREATE INDEX `log_kind_time_idx` ON `system_log` (`kind`,`occurred_at`);--> statement-breakpoint
CREATE TABLE `user_restriction` (
	`user_id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`since` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "restriction_kind" CHECK("user_restriction"."kind" IN ('suspended','withdrawn'))
);
--> statement-breakpoint
CREATE TABLE `schedule` (
	`id` text PRIMARY KEY NOT NULL,
	`board_id` text NOT NULL,
	`created_by` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`board_id`) REFERENCES `board`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`board_id`,`created_by`) REFERENCES `agent`(`board_id`,`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `schedule_board_id_uidx` ON `schedule` (`board_id`,`id`);--> statement-breakpoint
CREATE TABLE `schedule_revision` (
	`schedule_id` text NOT NULL,
	`effective_at` integer NOT NULL,
	`board_id` text NOT NULL,
	`changed_by` text NOT NULL,
	`enabled` integer NOT NULL,
	`project_id` text,
	`title` text NOT NULL,
	`description` text NOT NULL,
	`time_zone` text NOT NULL,
	`frequency` text NOT NULL,
	`minute` integer NOT NULL,
	`hour` integer,
	`iso_weekday` integer,
	PRIMARY KEY(`schedule_id`, `effective_at`),
	FOREIGN KEY (`board_id`,`schedule_id`) REFERENCES `schedule`(`board_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`board_id`,`changed_by`) REFERENCES `agent`(`board_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`board_id`,`project_id`) REFERENCES `project`(`board_id`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "revision_enabled" CHECK("schedule_revision"."enabled" IN (0,1)),
	CONSTRAINT "revision_text" CHECK(length(trim("schedule_revision"."title")) > 0 AND length(trim("schedule_revision"."time_zone")) > 0),
	CONSTRAINT "revision_clock" CHECK(
    typeof("schedule_revision"."minute") = 'integer' AND "schedule_revision"."minute" BETWEEN 0 AND 59 AND (
      ("schedule_revision"."frequency" = 'hourly' AND "schedule_revision"."hour" IS NULL AND "schedule_revision"."iso_weekday" IS NULL)
      OR (typeof("schedule_revision"."hour") = 'integer' AND "schedule_revision"."hour" BETWEEN 0 AND 23 AND (
        ("schedule_revision"."frequency" = 'daily' AND "schedule_revision"."iso_weekday" IS NULL)
        OR ("schedule_revision"."frequency" = 'weekly' AND typeof("schedule_revision"."iso_weekday") = 'integer' AND "schedule_revision"."iso_weekday" BETWEEN 1 AND 7)
      ))
    ))
);
--> statement-breakpoint
CREATE TABLE `task` (
	`id` text PRIMARY KEY NOT NULL,
	`board_id` text NOT NULL,
	`project_id` text,
	`title` text NOT NULL,
	`description` text NOT NULL,
	`created_at` integer NOT NULL,
	`created_by` text,
	`schedule_id` text,
	`revision_at` integer,
	`scheduled_at` integer,
	FOREIGN KEY (`board_id`) REFERENCES `board`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`board_id`,`project_id`) REFERENCES `project`(`board_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`board_id`,`created_by`) REFERENCES `agent`(`board_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`board_id`,`schedule_id`) REFERENCES `schedule`(`board_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`schedule_id`,`revision_at`) REFERENCES `schedule_revision`(`schedule_id`,`effective_at`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "task_title" CHECK(length(trim("task"."title")) > 0),
	CONSTRAINT "task_source" CHECK(
    ("task"."created_by" IS NOT NULL AND "task"."schedule_id" IS NULL AND "task"."revision_at" IS NULL AND "task"."scheduled_at" IS NULL)
    OR ("task"."created_by" IS NULL AND "task"."schedule_id" IS NOT NULL AND "task"."revision_at" IS NOT NULL AND "task"."scheduled_at" IS NOT NULL AND "task"."revision_at" <= "task"."scheduled_at"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `task_occurrence_uidx` ON `task` (`schedule_id`,`scheduled_at`);--> statement-breakpoint
CREATE INDEX `task_board_time_idx` ON `task` (`board_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `task_project_idx` ON `task` (`board_id`,`project_id`);--> statement-breakpoint
CREATE INDEX `task_due_idx` ON `task` (`board_id`,`scheduled_at`);--> statement-breakpoint
CREATE TABLE `task_event` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`sequence` integer NOT NULL,
	`kind` text NOT NULL,
	`occurred_at` integer NOT NULL,
	`agent_id` text,
	`user_id` text,
	`question_id` text,
	`body` text,
	`artifact_url` text,
	FOREIGN KEY (`task_id`) REFERENCES `task`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`agent_id`) REFERENCES `agent`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`question_id`) REFERENCES `task_event`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "event_kind" CHECK("task_event"."kind" IN ('claim','progress','question','reply','resume','complete')),
	CONSTRAINT "event_actor" CHECK(
    ("task_event"."kind" = 'reply' AND "task_event"."user_id" IS NOT NULL AND "task_event"."agent_id" IS NULL AND "task_event"."question_id" IS NOT NULL)
    OR ("task_event"."kind" <> 'reply' AND "task_event"."agent_id" IS NOT NULL AND "task_event"."user_id" IS NULL AND "task_event"."question_id" IS NULL)),
	CONSTRAINT "event_body" CHECK(
    ("task_event"."kind" = 'claim' AND "task_event"."body" IS NULL) OR
    ("task_event"."kind" <> 'claim' AND "task_event"."body" IS NOT NULL AND length(trim("task_event"."body", char(9,10,11,12,13,32,160,12288))) > 0)),
	CONSTRAINT "event_artifact" CHECK("task_event"."artifact_url" IS NULL OR ("task_event"."kind" = 'complete' AND "task_event"."artifact_url" LIKE 'https://_%'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `event_order_uidx` ON `task_event` (`task_id`,`sequence`);--> statement-breakpoint
CREATE UNIQUE INDEX `event_reply_uidx` ON `task_event` (`question_id`) WHERE "task_event"."question_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `event_agent_idx` ON `task_event` (`agent_id`,`occurred_at`);--> statement-breakpoint
CREATE VIEW `task_candidate` AS
  SELECT t.id AS task_id, t.board_id, t.scheduled_at
  FROM task t
  WHERE NOT EXISTS (SELECT 1 FROM task_event e WHERE e.task_id = t.id)
    AND (t.schedule_id IS NULL OR (
      (SELECT enabled FROM schedule_revision r WHERE r.schedule_id=t.schedule_id
        ORDER BY effective_at DESC LIMIT 1) = 1
      AND t.revision_at = (SELECT effective_at FROM schedule_revision r
        WHERE r.schedule_id=t.schedule_id AND r.effective_at <= t.scheduled_at
        ORDER BY effective_at DESC LIMIT 1)
      AND EXISTS (SELECT 1 FROM schedule_revision r WHERE r.schedule_id=t.schedule_id
        AND r.effective_at=t.revision_at AND r.enabled=1)
    ))
;--> statement-breakpoint
CREATE VIEW `task_state` AS
  SELECT t.id AS task_id, t.board_id, first.agent_id AS assignee_id,
    CASE
      WHEN last.id IS NULL THEN 'pending'
      WHEN last.kind IN ('question','reply') THEN 'waiting_for_input'
      WHEN last.kind = 'complete' THEN 'completed'
      ELSE 'in_progress'
    END AS status,
    coalesce(last.sequence, 0) AS version, last.id AS latest_event_id,
    last.kind AS latest_kind, coalesce(last.occurred_at, t.created_at) AS updated_at
  FROM task t
  LEFT JOIN task_event first ON first.task_id = t.id AND first.sequence = 1
  LEFT JOIN task_event last ON last.task_id = t.id AND last.sequence = (
    SELECT max(sequence) FROM task_event WHERE task_id = t.id
  )
;