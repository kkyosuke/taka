ALTER TABLE `notification_preference` ADD `updated_at` integer NOT NULL DEFAULT 0 CHECK (typeof(`updated_at`) = 'integer' AND `updated_at` >= 0);
