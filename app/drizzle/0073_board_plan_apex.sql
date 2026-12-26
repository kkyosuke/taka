ALTER TABLE `board_plan` ADD `plan_tier` text CHECK(`plan_tier` IS NULL OR `plan_tier` IN ('free', 'pro', 'premium', 'apex'));
