CREATE TABLE `work_proposal` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`reason` text NOT NULL,
	`target_id` text,
	`steps` text NOT NULL,
	`created_at` integer NOT NULL,
	`decision` text,
	`decided_by` text,
	`decided_at` integer,
	FOREIGN KEY (`task_id`) REFERENCES `task`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`agent_id`) REFERENCES `agent`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`target_id`) REFERENCES `agent`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `pending_work_proposal` ON `work_proposal` (`task_id`) WHERE decision IS NULL;--> statement-breakpoint
CREATE INDEX `work_proposal_history` ON `work_proposal` (`task_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `request_template` (
	`id` text PRIMARY KEY NOT NULL,
	`board_id` text NOT NULL,
	`name` text NOT NULL,
	`quick` integer NOT NULL,
	`title` text NOT NULL,
	`description` text NOT NULL,
	`priority` text NOT NULL,
	`project_id` text,
	FOREIGN KEY (`board_id`) REFERENCES `board`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `template_name` ON `request_template` (`board_id`,`name`);--> statement-breakpoint
CREATE TABLE `work_change` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`sequence` integer NOT NULL,
	`kind` text NOT NULL,
	`from_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`note` text NOT NULL,
	`owner_id` text NOT NULL,
	`occurred_at` integer NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `task`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`from_id`) REFERENCES `agent`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`agent_id`) REFERENCES `agent`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `work_sequence` ON `work_change` (`task_id`,`sequence`);--> statement-breakpoint
ALTER TABLE `task_attachment` ADD `shared` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `task_attachment` ADD `submitted_by` text;--> statement-breakpoint
ALTER TABLE `task_attachment` ADD `submitted_at` integer;--> statement-breakpoint
ALTER TABLE `task_event` ADD `next_update_minutes` integer;--> statement-breakpoint
DROP VIEW `task_state`;--> statement-breakpoint
CREATE VIEW `task_state` AS
  SELECT t.id AS task_id, t.board_id, coalesce(w.agent_id, first.agent_id) AS assignee_id,
    CASE WHEN t.cancelled_at IS NULL AND w.kind = 'pause' THEN 1 ELSE 0 END AS paused,
    CASE WHEN w.sequence > last.sequence THEN w.kind END AS control_kind,
    CASE WHEN d.decided_at > max(last.occurred_at,coalesce(w.occurred_at,0)) THEN d.decided_at + 3600000
      WHEN w.sequence > last.sequence THEN w.occurred_at + 3600000
      ELSE last.occurred_at + coalesce(last.next_update_minutes,60)*60000 END AS stall_at,
    CASE
      WHEN t.cancelled_at IS NOT NULL THEN 'cancelled'
      WHEN last.id IS NULL THEN 'pending'
      WHEN last.kind IN ('question','reply') THEN 'waiting_for_input'
      WHEN last.kind = 'complete' THEN 'completed'
      ELSE 'in_progress'
    END AS status,
    max(coalesce(w.sequence,0), coalesce(last.sequence, 0)) AS version, last.id AS latest_event_id,
    last.kind AS latest_kind, coalesce(t.cancelled_at, max(last.occurred_at,coalesce(w.occurred_at,0),coalesce(d.decided_at,0)), t.request_updated_at, t.created_at) AS updated_at
  FROM task t
  LEFT JOIN work_proposal d ON d.id=(
    SELECT id FROM work_proposal WHERE task_id=t.id AND decided_at IS NOT NULL ORDER BY decided_at DESC LIMIT 1
  )
  LEFT JOIN work_change w ON w.task_id=t.id AND w.sequence=(
    SELECT max(sequence) FROM work_change WHERE task_id=t.id
  )
  LEFT JOIN task_event first ON first.task_id = t.id AND first.sequence = 1
  LEFT JOIN task_event last ON last.task_id = t.id AND last.sequence = (
    SELECT max(sequence) FROM task_event WHERE task_id = t.id
  )
;
--> statement-breakpoint
CREATE TRIGGER work_change_guard BEFORE INSERT ON work_change
BEGIN
  SELECT RAISE(ABORT, 'invalid task transition') WHERE NOT EXISTS (
    SELECT 1 FROM task_state s JOIN board b ON b.id=s.board_id
    WHERE s.task_id=NEW.task_id AND s.version+1=NEW.sequence
      AND (s.status='in_progress' OR (s.status='waiting_for_input' AND s.latest_kind='reply' AND NEW.kind='handoff'))
      AND s.assignee_id=NEW.from_id AND NEW.occurred_at>=s.updated_at
      AND b.owner_id=NEW.owner_id AND NOT EXISTS (SELECT 1 FROM user_restriction WHERE user_id=b.owner_id)
      AND ((NEW.kind='pause' AND s.paused=0 AND NEW.agent_id=NEW.from_id)
        OR (NEW.kind='restart' AND s.paused=1 AND NEW.agent_id=NEW.from_id)
        OR (NEW.kind='handoff' AND s.paused=0 AND NEW.agent_id<>NEW.from_id AND length(trim(NEW.note))>0
          AND EXISTS (SELECT 1 FROM agent a WHERE a.id=NEW.agent_id AND a.board_id=s.board_id AND a.disabled_at IS NULL)))
  );
END;
--> statement-breakpoint
CREATE TRIGGER work_change_no_update BEFORE UPDATE ON work_change
BEGIN
  SELECT RAISE(ABORT, 'invalid task transition');
END;
--> statement-breakpoint
CREATE TRIGGER work_change_no_delete BEFORE DELETE ON work_change
BEGIN
  SELECT RAISE(ABORT, 'invalid task transition');
END;
--> statement-breakpoint
CREATE TRIGGER paused_event_guard BEFORE INSERT ON task_event
WHEN EXISTS (SELECT 1 FROM task_state WHERE task_id=NEW.task_id AND paused=1)
  OR (NEW.next_update_minutes IS NOT NULL AND (NEW.kind NOT IN ('progress','resume') OR NEW.next_update_minutes NOT BETWEEN 5 AND 60))
BEGIN
  SELECT RAISE(ABORT, 'invalid task transition');
END;
--> statement-breakpoint
CREATE TRIGGER paused_followup_guard BEFORE INSERT ON followup_proposal
WHEN EXISTS (SELECT 1 FROM task_state WHERE task_id=NEW.source_id AND paused=1)
BEGIN
  SELECT RAISE(ABORT, 'invalid task transition');
END;
--> statement-breakpoint
CREATE TRIGGER work_proposal_guard BEFORE INSERT ON work_proposal
BEGIN
  SELECT RAISE(ABORT, 'invalid task transition')
  WHERE NEW.decision IS NOT NULL OR NOT EXISTS (
    SELECT 1 FROM task_state s JOIN agent a ON a.id=s.assignee_id
    WHERE s.task_id=NEW.task_id AND s.assignee_id=NEW.agent_id AND a.disabled_at IS NULL
      AND s.status='in_progress' AND s.paused=0
      AND ((NEW.target_id IS NULL AND json_array_length(NEW.steps) BETWEEN 2 AND 10)
        OR (NEW.target_id<>NEW.agent_id AND json_array_length(NEW.steps)=0 AND
          EXISTS (SELECT 1 FROM agent WHERE id=NEW.target_id AND board_id=s.board_id AND disabled_at IS NULL)))
  );
END;
--> statement-breakpoint
CREATE TRIGGER work_proposal_decide BEFORE UPDATE ON work_proposal
BEGIN
  SELECT RAISE(ABORT, 'invalid task transition')
  WHERE OLD.decision IS NOT NULL OR NEW.decision IS NULL OR NEW.decision NOT IN ('approve','reject')
    OR NEW.id<>OLD.id OR NEW.task_id<>OLD.task_id OR NEW.agent_id<>OLD.agent_id OR NEW.reason<>OLD.reason
    OR NEW.steps<>OLD.steps OR NEW.target_id IS NOT OLD.target_id OR NEW.created_at<>OLD.created_at
    OR NEW.decided_at IS NULL OR NEW.decided_at<OLD.created_at
    OR NOT EXISTS (
      SELECT 1 FROM task_state s JOIN board b ON b.id=s.board_id
      JOIN agent a ON a.id=OLD.agent_id WHERE s.task_id=OLD.task_id AND b.owner_id=NEW.decided_by
        AND NOT EXISTS (SELECT 1 FROM user_restriction WHERE user_id=b.owner_id)
        AND (NEW.decision='reject' OR (s.assignee_id=OLD.agent_id AND a.disabled_at IS NULL AND s.paused=0
          AND (s.status='in_progress' OR (OLD.target_id IS NULL AND s.status='waiting_for_input'))))
    );
END;
--> statement-breakpoint
-- A decision starts a new reporting window, even if the AI last checked in hours ago.
CREATE TRIGGER work_proposal_reset AFTER UPDATE ON work_proposal
BEGIN
  DELETE FROM todo_notice_read WHERE task_id=NEW.task_id AND kind='stalled';
END;
--> statement-breakpoint
-- Create all approved children or change ownership within the decision statement.
CREATE TRIGGER work_proposal_apply AFTER UPDATE ON work_proposal WHEN NEW.decision='approve'
BEGIN
  INSERT INTO task(id,board_id,parent_id,request_id,request_updated_at,created_at,title,description,project_id,priority)
  SELECT json_extract(j.value,'$.id'),t.board_id,t.id,'plan:'||NEW.id||':'||j.key,NEW.decided_at,NEW.decided_at,
    json_extract(j.value,'$.title'),json_extract(j.value,'$.description'),t.project_id,t.priority
  FROM task t,json_each(NEW.steps) j WHERE t.id=NEW.task_id ORDER BY j.key;
  INSERT INTO work_change(id,task_id,sequence,kind,from_id,agent_id,note,owner_id,occurred_at)
  SELECT NEW.id,NEW.task_id,s.version+1,'handoff',NEW.agent_id,NEW.target_id,NEW.reason,NEW.decided_by,NEW.decided_at
  FROM task_state s WHERE s.task_id=NEW.task_id AND NEW.target_id IS NOT NULL;
END;
--> statement-breakpoint
CREATE TRIGGER work_change_reset AFTER INSERT ON work_change
BEGIN
  DELETE FROM todo_notice_read WHERE task_id=NEW.task_id AND kind='stalled';
  UPDATE work_proposal SET decision='reject',decided_at=NEW.occurred_at,decided_by=NEW.owner_id
    WHERE task_id=NEW.task_id AND decision IS NULL AND NEW.kind='handoff';
END;
--> statement-breakpoint
-- A pending handoff must be decided before asking the owner a new question.
CREATE TRIGGER pending_decision_guard BEFORE INSERT ON task_event
WHEN NEW.kind IN ('question','complete') AND EXISTS (
  SELECT 1 FROM work_proposal WHERE task_id=NEW.task_id AND decision IS NULL
    AND (NEW.kind='complete' OR target_id IS NOT NULL)
)
BEGIN
  SELECT RAISE(ABORT, 'invalid task transition');
END;
