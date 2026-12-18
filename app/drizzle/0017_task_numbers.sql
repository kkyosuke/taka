CREATE TABLE `task_number` (
	`task_id` text PRIMARY KEY NOT NULL,
	`board_id` text NOT NULL,
	`number` integer NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `task`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`board_id`) REFERENCES `board`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "task_number_positive" CHECK(typeof("task_number"."number") = 'integer' AND "task_number"."number" BETWEEN 1 AND 9007199254740991)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `task_number_board_uidx` ON `task_number` (`board_id`,`number`);--> statement-breakpoint
CREATE TABLE `task_number_counter` (
	`board_id` text PRIMARY KEY NOT NULL,
	`last_number` integer NOT NULL,
	FOREIGN KEY (`board_id`) REFERENCES `board`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "task_number_counter_positive" CHECK(typeof("task_number_counter"."last_number") = 'integer' AND "task_number_counter"."last_number" BETWEEN 1 AND 9007199254740991)
);

--> statement-breakpoint
INSERT INTO task_number (task_id, board_id, number)
SELECT id, board_id, row_number() OVER (PARTITION BY board_id ORDER BY created_at, id)
FROM task;
--> statement-breakpoint
INSERT INTO task_number_counter (board_id, last_number)
SELECT board_id, max(number) FROM task_number GROUP BY board_id;
--> statement-breakpoint
-- Every task insert path, including nested inserts, shares this allocator.
-- SQLite serializes writers. A persistent high-water mark prevents reuse.
CREATE TRIGGER task_number_allocate AFTER INSERT ON task
BEGIN
  INSERT INTO task_number_counter (board_id, last_number) VALUES (NEW.board_id, 1)
  ON CONFLICT(board_id) DO UPDATE SET last_number = last_number + 1;
  INSERT INTO task_number (task_id, board_id, number)
  SELECT NEW.id, NEW.board_id, last_number
  FROM task_number_counter WHERE board_id = NEW.board_id;
END;
--> statement-breakpoint
CREATE TRIGGER task_number_insert_guard BEFORE INSERT ON task_number
WHEN NOT EXISTS (SELECT 1 FROM task WHERE id = NEW.task_id AND board_id = NEW.board_id)
BEGIN
  SELECT RAISE(ABORT, 'invalid task number board');
END;
--> statement-breakpoint
CREATE TRIGGER task_number_update_guard BEFORE UPDATE ON task_number
BEGIN
  SELECT RAISE(ABORT, 'immutable task number');
END;
--> statement-breakpoint
CREATE TRIGGER task_number_counter_guard BEFORE UPDATE ON task_number_counter
WHEN NEW.board_id IS NOT OLD.board_id OR NEW.last_number <> OLD.last_number + 1
BEGIN
  SELECT RAISE(ABORT, 'invalid task number progression');
END;
--> statement-breakpoint
CREATE TRIGGER task_number_counter_no_delete BEFORE DELETE ON task_number_counter
BEGIN
  SELECT RAISE(ABORT, 'immutable task number counter');
END;
