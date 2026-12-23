ALTER TABLE instruction_revision ADD extra_hooks text CHECK (extra_hooks IS NULL OR json_type(extra_hooks) = 'object');--> statement-breakpoint
CREATE VIEW instruction_entry AS
SELECT board_id, version, project_id, agent_id, instructions, created_at, hook FROM instruction_revision
UNION ALL
SELECT r.board_id, r.version, r.project_id, r.agent_id, e.value, r.created_at, e.key
FROM instruction_revision r, json_each(r.extra_hooks) e WHERE r.extra_hooks IS NOT NULL;
