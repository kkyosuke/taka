CREATE TABLE `profile_icon` (
  `user_id` text PRIMARY KEY NOT NULL REFERENCES `user`(`id`) ON DELETE CASCADE,
  `revision` text NOT NULL,
  `jpeg` text NOT NULL CHECK (length(`jpeg`) BETWEEN 1 AND 65536)
);
