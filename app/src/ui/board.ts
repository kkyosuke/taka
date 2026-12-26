import { updateAgentGuide } from "./agent-guide.ts";
import { attachmentLimits, previewScale } from "../shared/attachments.ts";
import {
  agentIconCatalog,
  agentIconPresetIds,
  agentIconPresetList,
  agentIconRevisionPattern,
  agentIconUrl,
  agentInitial,
  defaultAgentColor,
  inferAgentIconPreset,
  isAgentIconPreset,
  renderAgentIconSvg,
  resolveAgentIcon,
} from "../shared/agent-icons.ts";
import { snapshotEligibility } from "../shared/dependency-eligibility.ts";
import { instructionLearningModeMeta } from "../shared/instruction-learning.ts";
import { instructionHookMeta } from "@taka/mcp/instruction-hooks";
import { MAX_STEP_DAY_OFFSET, validateStepStarts } from "@taka/mcp/schedule-values";
import { statuses } from "@taka/mcp/task-values";
import { awaitsAgentResume, hayateGroups } from "../shared/hayate-groups.ts";
import { projectMemberRoles, projectRoleLabels } from "../shared/sharing.ts";
import { isSkyVisitor, rareSkyBucket, selectRareSky, selectSkyVisitor, skyVisitors } from "../shared/sky-phenomena.ts";

Object.assign(window, {
  updateAgentGuide,
  taskStatuses: statuses,
  instructionHooks: instructionHookMeta,
  instructionLearningModes: instructionLearningModeMeta,
  snapshotEligibility,
  awaitsAgentResume,
  hayateGroups,
  attachmentLimits,
  previewScale,
  takaScheduleValidation: Object.freeze({ MAX_STEP_DAY_OFFSET, validateStepStarts }),
  takaSharing: Object.freeze({ roleLabels: projectRoleLabels, memberRoles: projectMemberRoles }),
  skyPhenomena: Object.freeze({ isSkyVisitor, rareSkyBucket, selectRareSky, selectSkyVisitor, skyVisitors }),
  takaAgentIcons: Object.freeze({
    catalog: agentIconCatalog,
    presetIds: agentIconPresetIds,
    presets: agentIconPresetList,
    revisionPattern: agentIconRevisionPattern,
    url: agentIconUrl,
    initial: agentInitial,
    defaultColor: defaultAgentColor,
    infer: inferAgentIconPreset,
    isPreset: isAgentIconPreset,
    renderSvg: renderAgentIconSvg,
    resolve: resolveAgentIcon,
  }),
});
