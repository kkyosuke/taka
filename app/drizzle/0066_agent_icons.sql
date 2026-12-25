ALTER TABLE `agent` ADD `icon_preset` text CHECK (`icon_preset` IS NULL OR `icon_preset` IN ('claude','codex','chatgpt','gemini','grok','copilot','cursor','deepseek','perplexity','antigravity','bot','initial'));
--> statement-breakpoint
CREATE TABLE `agent_icon` (
  `agent_id` text PRIMARY KEY NOT NULL REFERENCES `agent`(`id`) ON DELETE CASCADE,
  `revision` text NOT NULL,
  `media` text NOT NULL,
  `data` text NOT NULL,
  CONSTRAINT `agent_icon_media` CHECK (`agent_icon`.`media` IN ('image/jpeg','image/png')),
  CONSTRAINT `agent_icon_size` CHECK (length(`agent_icon`.`data`) BETWEEN 1 AND 65536)
);
