CREATE TABLE `support_reply` (
  `user_id` text NOT NULL,
  `inquiry_id` text NOT NULL,
  `id` text NOT NULL,
  `author_id` text NOT NULL,
  `body` text NOT NULL,
  `sent_at` integer NOT NULL,
  PRIMARY KEY(`user_id`, `inquiry_id`, `id`),
  FOREIGN KEY (`user_id`, `inquiry_id`) REFERENCES `support_inquiry`(`user_id`, `id`) ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `support_reply_thread_time_idx` ON `support_reply` (`user_id`, `inquiry_id`, `sent_at`, `id`);
--> statement-breakpoint
CREATE TRIGGER support_reply_audit AFTER INSERT ON support_reply
BEGIN
  INSERT INTO system_log (id, kind, code, actor_id, target_type, target_id, occurred_at)
  VALUES (lower(hex(randomblob(16))), 'audit', 'support.reply', NEW.author_id, 'support_inquiry', NEW.inquiry_id, NEW.sent_at);
END;
