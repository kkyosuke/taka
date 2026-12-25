-- Step 5: proxy agent rows enabling a shared project member's AI agent (MCP/Bearer)
-- to collaborate inside the shared project's board while preserving all composite board FKs.
-- 100% additive; native board agents always have source_agent_id IS NULL.
ALTER TABLE `agent` ADD `source_agent_id` text REFERENCES `agent`(`id`) ON DELETE cascade;--> statement-breakpoint
ALTER TABLE `agent` ADD `proxy_project_id` text;--> statement-breakpoint
ALTER TABLE `agent` ADD `proxy_user_id` text REFERENCES `user`(`id`) ON DELETE cascade;--> statement-breakpoint
CREATE UNIQUE INDEX `agent_proxy_uidx` ON `agent` (`board_id`, `source_agent_id`, `proxy_project_id`) WHERE `source_agent_id` IS NOT NULL;--> statement-breakpoint
CREATE INDEX `agent_source_idx` ON `agent` (`source_agent_id`) WHERE `source_agent_id` IS NOT NULL;--> statement-breakpoint
CREATE INDEX `agent_proxy_member_idx` ON `agent` (`board_id`, `proxy_project_id`, `proxy_user_id`) WHERE `source_agent_id` IS NOT NULL;
