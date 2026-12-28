ALTER TABLE `board_plan` ADD `plan_code` text CHECK(`plan_code` IS NULL OR `plan_code` IN ('free', 'standard', 'pro', 'apex'));
