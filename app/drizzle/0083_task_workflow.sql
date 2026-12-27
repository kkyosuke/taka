-- 100% additive column for one-off sequential task workflows; existing rows stay NULL.
ALTER TABLE `task` ADD `workflow` text CHECK (`workflow` IS NULL OR (typeof(`workflow`) = 'text' AND json_valid(`workflow`)));
