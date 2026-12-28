-- 100% additive columns for parallel workflow stages & lanes (Fan-out / Fan-in).
ALTER TABLE `task` ADD `flow_stage` integer;--> statement-breakpoint
ALTER TABLE `task` ADD `flow_lane` integer;--> statement-breakpoint
CREATE UNIQUE INDEX `task_flow_stage_lane_uidx` ON `task` (`parent_id`, `flow_stage`, `flow_lane`) WHERE `flow_stage` IS NOT NULL;
