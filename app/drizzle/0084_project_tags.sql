CREATE TABLE project_tag (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  name TEXT NOT NULL CONSTRAINT project_tag_name CHECK (length(trim(name)) BETWEEN 1 AND 48),
  color TEXT NOT NULL CONSTRAINT project_tag_hex CHECK (
    length(color) = 7 AND substr(color,1,1) = '#' AND substr(color,2) NOT GLOB '*[^0-9a-fA-F]*'
  )
);
--> statement-breakpoint
CREATE UNIQUE INDEX project_tag_name_uidx ON project_tag(project_id, name COLLATE NOCASE);
--> statement-breakpoint
CREATE UNIQUE INDEX project_tag_id_uidx ON project_tag(project_id, id);
--> statement-breakpoint
ALTER TABLE task ADD COLUMN tag_revision TEXT;
--> statement-breakpoint
CREATE UNIQUE INDEX task_project_id_uidx ON task(project_id, id);
--> statement-breakpoint
-- Both sides of the link must belong to the same project.
CREATE TABLE task_tag (
  task_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  tag_id TEXT NOT NULL,
  PRIMARY KEY (task_id, tag_id),
  -- A move updates the task before replacing its links in the same batch.
  FOREIGN KEY (project_id, task_id) REFERENCES task(project_id, id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (project_id, tag_id) REFERENCES project_tag(project_id, id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX task_tag_tag_idx ON task_tag(tag_id);
