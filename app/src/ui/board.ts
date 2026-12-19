import { statuses } from "@taka/mcp/task-values";
import { awaitsAgentResume, hayateGroups } from "../shared/hayate-groups.ts";

Object.assign(window, { taskStatuses: statuses, awaitsAgentResume, hayateGroups });
