CREATE TABLE `profile_icon` (
  `user_id` text PRIMARY KEY NOT NULL REFERENCES `user`(`id`) ON DELETE CASCADE,
  `revision` text NOT NULL,
  `jpeg` text NOT NULL,
  CONSTRAINT `profile_icon_size` CHECK (length(`profile_icon`.`jpeg`) BETWEEN 1 AND 65536)
);
