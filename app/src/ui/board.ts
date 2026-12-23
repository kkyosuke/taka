import { attachmentLimits, previewScale } from "../shared/attachments.ts";
import { snapshotEligibility } from "../shared/dependency-eligibility.ts";
import { instructionHookMeta } from "@taka/mcp/instruction-hooks";
import { statuses } from "@taka/mcp/task-values";
import { awaitsAgentResume, hayateGroups } from "../shared/hayate-groups.ts";

Object.assign(window, {
  taskStatuses: statuses,
  instructionHooks: instructionHookMeta,
  snapshotEligibility,
  awaitsAgentResume,
  hayateGroups,
  attachmentLimits,
  previewScale,
});
