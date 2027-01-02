import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";

let cachedSteps: readonly (readonly [string, string])[] | undefined;
const memorySnapshots = new Map<string, Uint8Array>();

function migrationSteps() {
  if (cachedSteps) return cachedSteps;
  const read = (file: string) =>
    readFileSync(new URL("../drizzle/" + file, import.meta.url), "utf8");
  const initial = read("0000_initial.sql");
  const start = initial.indexOf("CREATE TABLE `agent` (");
  if (start < 0) throw new Error("Missing domain schema in 0000_initial.sql");
  cachedSteps = [
    ["0000_domain", initial.slice(start)],
    ["0001_domain_guards", read("0001_domain_guards.sql")],
    ["0002_notification_delivery", read("0002_notification_delivery.sql")],
    [
      "0003_admin",
      read("0003_admin.sql")
        .replace(
          "email_verified AS verified,created_at AS registered_at",
          "emailVerified AS verified, CAST(round(unixepoch(createdAt,'subsec')*1000) AS INTEGER) AS registered_at",
        )
        .replaceAll("session WHERE user_id", "session WHERE userId")
        .replace("r.user_id=NEW.user_id", "r.user_id=NEW.userId"),
    ],
    ["0004_web_requests", read("0004_web_requests.sql")],
    ["0005_mcp_oauth", read("0005_mcp_oauth.sql")],
    ["0006_legal_consent", read("0006_legal_consent.sql")],
    ["0007_task_planning", read("0007_task_planning.sql")],
    ["0008_project_mcp_permission", read("0008_project_mcp_permission.sql")],
    ["0009_login_identity", read("0009_login_identity.sql")],
    ["0010_question_reply_options", read("0010_question_reply_options.sql")],
    ["0011_task_assignment", read("0011_task_assignment.sql")],
    ["0012_task_duplicates", read("0012_task_duplicates.sql")],
    ["0013_review_decisions", read("0013_review_decisions.sql")],
    ["0014_request_intake", read("0014_request_intake.sql")],
    ["0015_task_attachments", read("0015_task_attachments.sql")],
    ["0016_followup_proposals", read("0016_followup_proposals.sql")],
    ["0017_task_numbers", read("0017_task_numbers.sql")],
    ["0018_structured_authoring", read("0018_structured_authoring.sql")],
    ["0019_todo_notices", read("0019_todo_notices.sql")],
    ["0020_quick_creation", read("0020_quick_creation.sql")],
    ["0021_collaboration", read("0021_collaboration.sql")],
    ["0022_r2_attachments", read("0022_r2_attachments.sql")],
    ["0023_schedule_brief", read("0023_schedule_brief.sql")],
    ["0024_hayate", read("0024_hayate.sql")],
    ["0025_question_snooze", read("0025_question_snooze.sql")],
    ["0026_hayate_decision", read("0026_hayate_decision.sql")],
    ["0027_project_defaults", read("0027_project_defaults.sql")],
    ["0028_image_marks", read("0028_image_marks.sql")],
    ["0029_agent_patrol", read("0029_agent_patrol.sql")],
    ["0030_schedule_flow", read("0030_schedule_flow.sql")],
    ["0031_schedule_owner", read("0031_schedule_owner.sql")],
    ["0032_web_push", read("0032_web_push.sql")],
    ["0033_completion_review", read("0033_completion_review.sql")],
    ["0034_support_inquiry", read("0034_support_inquiry.sql")],
    ["0035_question_type", read("0035_question_type.sql")],
    ["0036_diagnostics", read("0036_diagnostics.sql")],
    ["0037_heartbeat", read("0037_heartbeat.sql")],
    ["0038_daily_stats", read("0038_daily_stats.sql")],
    ["0039_alerts", read("0039_alerts.sql")],
    ["0040_hayate_legal_revision", read("0040_hayate_legal_revision.sql")],
    ["0041_schedule_push", read("0041_schedule_push.sql")],
    ["0042_assignment_clock", read("0042_assignment_clock.sql")],
    ["0043_support_replies", read("0043_support_replies.sql")],
    ["0044_monthly_schedules", read("0044_monthly_schedules.sql")],
    ["0045_notification_channels", read("0045_notification_channels.sql")],
    ["0046_profile_icon", read("0046_profile_icon.sql")],
    ["0047_revision_image", read("0047_revision_image.sql")],
    ["0048_hayate_image_privacy", read("0048_hayate_image_privacy.sql")],
    ["0049_revision_pen", read("0049_revision_pen.sql")],
    ["0050_github_connection", read("0050_github_connection.sql")],
    ["0051_attachment_delete_only", read("0051_attachment_delete_only.sql")],
    ["0052_instructions", read("0052_instructions.sql")],
    ["0053_privacy_release_revision", read("0053_privacy_release_revision.sql")],
    ["0054_board_plans", read("0054_board_plans.sql")],
    ["0055_board_plan_tiers", read("0055_board_plan_tiers.sql")],
    ["0056_schedule_weekdays", read("0056_schedule_weekdays.sql")],
    ["0057_owner_assigned_tasks", read("0057_owner_assigned_tasks.sql")],
    ["0058_instruction_hooks", read("0058_instruction_hooks.sql")],
    ["0059_instruction_batch", read("0059_instruction_batch.sql")],
    ["0060_query_indexes", read("0060_query_indexes.sql")],
    ["0061_instruction_learning", read("0061_instruction_learning.sql")],
    ["0062_privacy_instruction_learning", read("0062_privacy_instruction_learning.sql")],
    ["0063_stripe_billing", read("0063_stripe_billing.sql")],
    ["0064_billing_legal_revision", read("0064_billing_legal_revision.sql")],
    ["0065_project_sharing", read("0065_project_sharing.sql")],
    ["0066_agent_icons", read("0066_agent_icons.sql")],
    ["0067_billing_terms_v4_revision", read("0067_billing_terms_v4_revision.sql")],
    ["0068_project_sharing_collab", read("0068_project_sharing_collab.sql")],
    ["0069_project_sharing_notifications", read("0069_project_sharing_notifications.sql")],
    ["0070_project_sharing_member_assign", read("0070_project_sharing_member_assign.sql")],
    ["0071_project_sharing_mcp_agents", read("0071_project_sharing_mcp_agents.sql")],
    ["0072_live_sessions", read("0072_live_sessions.sql")],
    ["0073_board_plan_apex", read("0073_board_plan_apex.sql")],
    ["0074_apex_legal_revision", read("0074_apex_legal_revision.sql")],
    ["0075_assign_schedule_steps", read("0075_assign_schedule_steps.sql")],
    ["0076_plan_pricing_revision", read("0076_plan_pricing_revision.sql")],
    ["0077_billing_intro", read("0077_billing_intro.sql")],
    ["0078_intro_terms", read("0078_intro_terms.sql")],
    ["0079_live_voice_duration_quota", read("0079_live_voice_duration_quota.sql")],
    ["0080_schedule_step_starts", read("0080_schedule_step_starts.sql")],
    ["0081_notification_preference_updated_at", read("0081_notification_preference_updated_at.sql")],
    ["0082_notification_query_indexes", read("0082_notification_query_indexes.sql")],
    ["0083_task_workflow", read("0083_task_workflow.sql")],
    ["0084_project_tags", read("0084_project_tags.sql")],
    ["0085_task_start_at", read("0085_task_start_at.sql")],
    ["0086_plan_tier_standard", read("0086_plan_tier_standard.sql")],
    ["0087_pricing_revision_standard_legal", read("0087_pricing_revision_standard_legal.sql")],
    ["0088_task_documents", read("0088_task_documents.sql")],
    ["0089_task_templates", read("0089_task_templates.sql")],
    ["0090_parallel_workflows", read("0090_parallel_workflows.sql")],
    ["0091_team_memos", read("0091_team_memos.sql")],
    ["0092_deleted_request", read("0092_deleted_request.sql")],
  ];
  return cachedSteps;
}

// Better Auth already owns the first six tables on Node (camelCase columns).
// Normalize the user view and session references for the local Better Auth adapter.
export function migrateDomain(db: DatabaseSync) {
  let cacheKey: string | null = null;
  if (
    db.location() === null &&
    process.env.TAKA_NO_MIGRATION_CACHE !== "1" &&
    !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='taka_migration'").get()
  ) {
    cacheKey = createHash("sha256").update(db.serialize()).digest("base64");
    const cached = memorySnapshots.get(cacheKey);
    if (cached) {
      db.deserialize(cached);
      return;
    }
  }
  const steps = migrationSteps();
  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec(
      "CREATE TABLE IF NOT EXISTS taka_migration (name TEXT PRIMARY KEY NOT NULL)",
    );
    for (const [name, sql] of steps) {
      if (db.prepare("SELECT 1 FROM taka_migration WHERE name=?").get(name))
        continue;
      // Only rename the new, unreferenced staging table. SQLite otherwise
      // rewrites unrelated auth views, even with a partial local auth schema.
      if (name === "0022_r2_attachments" || name === "0049_revision_pen") {
        const prior = db.prepare("PRAGMA legacy_alter_table").get()?.legacy_alter_table;
        db.exec("PRAGMA legacy_alter_table=ON");
        try { db.exec(sql); }
        finally { if (!prior) db.exec("PRAGMA legacy_alter_table=OFF"); }
      } else db.exec(sql);
      db.prepare("INSERT INTO taka_migration(name) VALUES (?)").run(name);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  if (cacheKey) memorySnapshots.set(cacheKey, db.serialize());
}
