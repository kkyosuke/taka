ALTER TABLE `agent` ADD `assign_schedule_steps` integer DEFAULT false NOT NULL CHECK (`assign_schedule_steps` IN (0, 1));
