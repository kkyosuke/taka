import { attachmentLimits, previewScale } from "../shared/attachments.ts";
import { snapshotEligibility } from "../shared/dependency-eligibility.ts";
import { instructionLearningModeMeta } from "../shared/instruction-learning.ts";
import { instructionHookMeta } from "@taka/mcp/instruction-hooks";
import { statuses } from "@taka/mcp/task-values";
import { awaitsAgentResume, hayateGroups } from "../shared/hayate-groups.ts";
import { rareSkyBucket, selectRareSky, selectSkyVisitor } from "../shared/sky-phenomena.ts";

Object.assign(window, {
  taskStatuses: statuses,
  instructionHooks: instructionHookMeta,
  instructionLearningModes: instructionLearningModeMeta,
  snapshotEligibility,
  awaitsAgentResume,
  hayateGroups,
  attachmentLimits,
  previewScale,
  skyPhenomena: Object.freeze({ rareSkyBucket, selectRareSky, selectSkyVisitor }),
});
