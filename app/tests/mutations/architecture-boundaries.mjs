export default {
  files: {
    boardTs: "src/ui/board.ts",
    projects: "src/server/tasks/projects.ts",
    relay: "src/server/live/relay.ts",
    session: "src/server/live/session.ts",
    ask: "src/server/tasks/ask.ts",
    startupCompanion: "src/app/startup-companion.ts",
    plansService: "src/server/plans/service.ts",
    sharing: "src/server/tasks/sharing.ts",
    runtimeCf: "src/lib/runtime-cloudflare.ts",
    hayateTools: "src/server/tasks/hayate-tools.ts",
    memberPush: "src/server/notifications/member-push.ts",
    delivery: "src/server/notifications/delivery.ts",
  },
  cases: [
    [
      "boardTs",
      'import { MAX_STEP_DAY_OFFSET, validateStepStarts } from "@taka/mcp/schedule-values";',
      'import { MAX_STEP_DAY_OFFSET, validateStepStarts } from "@taka/mcp/schedules";',
    ],
    [
      "projects",
      'import { projectInstructionLimit } from "@taka/mcp/instruction-hooks";',
      'import { projectInstructionLimit } from "@taka/mcp/instructions";',
    ],
    [
      "relay",
      'import { catalog, type CompanionProfile as Companion } from "../../shared/companions.ts";',
      'import { catalog, type Companion } from "../../ui/companions.ts";',
    ],
    [
      "relay",
      'import { createTaskDatabase } from "../db/d1.ts";',
      'import { drizzle as createTaskDatabase } from "drizzle-orm/d1";',
    ],
    [
      "session",
      'import { catalog } from "../../shared/companions.ts";',
      'import { catalog } from "../../ui/companions.ts";',
    ],
    [
      "ask",
      'import { catalog } from "../../shared/companions.ts";',
      'import { catalog } from "../../ui/companions.ts";',
    ],
    [
      "startupCompanion",
      'import { catalog } from "@/shared/companions";',
      'import { catalog } from "@/ui/companions";',
    ],
    [
      "plansService",
      'import type { Actor } from "../actor.ts";',
      'import type { Actor } from "../tasks/identity.ts";',
    ],
    [
      "sharing",
      'import { emailAddress } from "../../shared/login-id.ts";',
      'import { emailAddress } from "../../lib/login-id.ts";',
    ],
    [
      "runtimeCf",
      'import "server-only";\n',
      "",
    ],
    [
      "hayateTools",
      "  type listTasks,\n",
      "  listTasks,\n",
    ],
    [
      "memberPush",
      "  type memberDeliveryTopics,\n",
      "  memberDeliveryTopics,\n",
    ],
    [
      "delivery",
      "  type memberDeliveryTopics,\n",
      "  memberDeliveryTopics,\n",
    ],
  ],
};
