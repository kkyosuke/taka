import { attachmentLimits, previewScale } from "../shared/attachments.ts";
import { snapshotEligibility } from "../shared/dependency-eligibility.ts";
import { statuses } from "@taka/mcp/task-values";
import { awaitsAgentResume, hayateGroups } from "../shared/hayate-groups.ts";

Object.assign(window, { taskStatuses: statuses, snapshotEligibility, awaitsAgentResume, hayateGroups, attachmentLimits, previewScale });
