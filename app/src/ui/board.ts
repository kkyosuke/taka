import { updateAgentGuide } from "./agent-guide.ts";
import {
  attachmentExtensionForMedia,
  attachmentLimits,
  isImageAttachmentMedia,
  isTextAttachmentMedia,
  maxBytesForMedia,
  previewScale,
} from "../shared/attachments.ts";
import {
  agentIconPresetList,
  agentIconRevisionPattern,
  agentIconUrl,
  agentInitial,
  renderAgentIconSvg,
  resolveAgentIcon,
} from "../shared/agent-icons.ts";
import { snapshotEligibility } from "../shared/dependency-eligibility.ts";
import { instructionLearningModeMeta } from "../shared/instruction-learning.ts";
import { instructionHookMeta } from "@taka/mcp/instruction-hooks";
import {
  mcpPromptCatalog,
  mcpResourceCatalog,
  mcpResourceTemplateCatalog,
} from "@taka/mcp/capabilities";
import {
  MAX_STEP_DAY_OFFSET,
  MAX_WORKFLOW_STEPS,
  countWorkflowLanes,
  hasParallelStages,
  normalizeWorkflowStages,
  validateStageStarts,
  validateStepStarts,
  workflowLaneStepIndex,
} from "@taka/mcp/schedule-values";
import {
  composeTaskStartAt,
  formatTaskStartAtJstParts,
  parseTaskStartAt,
  statuses,
  validateStartAtAgainstDueOn,
} from "@taka/mcp/task-values";
import { awaitsAgentResume, hayateGroups } from "../shared/hayate-groups.ts";
import { projectMemberRoles, projectRoleLabels } from "../shared/sharing.ts";
import { isSkyVisitor, rareSkyBucket, selectRareSky, selectSkyVisitor, skyVisitors } from "../shared/sky-phenomena.ts";
import {
  DEFAULT_DUPLICATE_THRESHOLD,
  MAX_DUPLICATE_SUGGESTIONS,
  MIN_DUPLICATE_QUERY_LENGTH,
  normalizeDuplicateText,
  rankDuplicateCandidates,
} from "../shared/duplicate-suggest.ts";

Object.assign(window, {
  updateAgentGuide,
  taskStatuses: statuses,
  instructionHooks: instructionHookMeta,
  takaMcpCapabilities: Object.freeze({
    prompts: mcpPromptCatalog,
    resources: mcpResourceCatalog,
    resourceTemplates: mcpResourceTemplateCatalog,
  }),
  instructionLearningModes: instructionLearningModeMeta,
  snapshotEligibility,
  awaitsAgentResume,
  hayateGroups,
  attachmentLimits,
  takaAttachmentTypes: Object.freeze({
    extensionLabel: attachmentExtensionForMedia,
    isImage: isImageAttachmentMedia,
    isText: isTextAttachmentMedia,
    maxBytes: maxBytesForMedia,
  }),
  previewScale,
  takaScheduleValidation: Object.freeze({
    MAX_STEP_DAY_OFFSET,
    MAX_WORKFLOW_STEPS,
    validateStepStarts,
    validateStageStarts,
    normalizeWorkflowStages,
    hasParallelStages,
    countWorkflowLanes,
    workflowLaneStepIndex,
  }),
  takaTaskStart: Object.freeze({
    compose: composeTaskStartAt,
    formatJstParts: formatTaskStartAtJstParts,
    parse: parseTaskStartAt,
    validateAgainstDueOn: validateStartAtAgainstDueOn,
  }),
  takaSharing: Object.freeze({ roleLabels: projectRoleLabels, memberRoles: projectMemberRoles }),
  skyPhenomena: Object.freeze({ isSkyVisitor, rareSkyBucket, selectRareSky, selectSkyVisitor, skyVisitors }),
  takaDuplicateSuggest: Object.freeze({
    MIN_QUERY_LENGTH: MIN_DUPLICATE_QUERY_LENGTH,
    DEFAULT_THRESHOLD: DEFAULT_DUPLICATE_THRESHOLD,
    MAX_SUGGESTIONS: MAX_DUPLICATE_SUGGESTIONS,
    normalizeText: normalizeDuplicateText,
    rankCandidates: rankDuplicateCandidates,
  }),
  takaAgentIcons: Object.freeze({
    presets: agentIconPresetList,
    revisionPattern: agentIconRevisionPattern,
    url: agentIconUrl,
    initial: agentInitial,
    renderSvg: renderAgentIconSvg,
    resolve: resolveAgentIcon,
  }),
});
