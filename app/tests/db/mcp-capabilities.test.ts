import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { handleMcp, type TaskOperations } from "@taka/mcp";
import {
  mcpPromptCatalog,
  mcpResourceCatalog,
  mcpResourceTemplateCatalog,
} from "@taka/mcp/capabilities";
import { migrateDomain } from "../../scripts/domain.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import { listSchedules, saveSchedule } from "../../src/server/schedules/service.ts";
import { agentInbox, getPendingActions, hasPendingReplies } from "../../src/server/tasks/inbox.ts";
import {
  getInstructions,
  listInstructionHistory,
  resolveHookInstructions,
  updateInstructions,
  updateInstructionsBatch,
} from "../../src/server/tasks/instructions.ts";
import { listIntake, routeIntake } from "../../src/server/tasks/intake.ts";
import { saveProject } from "../../src/server/tasks/projects.ts";
import {
  assignTask,
  detail,
  listProjects,
  listTasks,
  recordEvent,
  saveRequest,
  cancelScheduledRun,
  taskLatestKind,
  writeTask,
} from "../../src/server/tasks/service.ts";
import { acceptInviteToken, createInviteLink } from "../../src/server/tasks/sharing.ts";
import { taskErrorStatus } from "../../src/server/tasks/validation.ts";

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function createFixture(t: TestContext) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec(`
    CREATE TABLE session(userId TEXT);
    CREATE TABLE user(
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL DEFAULT 'User',
      email TEXT NOT NULL,
      emailVerified INTEGER NOT NULL DEFAULT 1,
      email_verified INTEGER NOT NULL DEFAULT 1,
      createdAt TEXT NOT NULL DEFAULT '2026-01-01T00:00:00.000Z'
    );
    INSERT INTO user(id,name,email,emailVerified,email_verified) VALUES
      ('u1','佐藤','sato@example.test',1,1),
      ('u2','鈴木','suzuki@example.test',1,1),
      ('u3','田中','tanaka@example.test',1,1),
      ('u4','外部ユーザー','outsider@example.test',1,1);
  `);
  migrateDomain(sqlite);
  const now = Date.UTC(2026, 4, 10, 9, 0, 0);
  sqlite.exec(`
    INSERT INTO board VALUES('b1','u1',${now}),('b2','u2',${now}),('b3','u3',${now}),('b4','u4',${now});
    INSERT INTO board_plan(board_id,plan_id,tier,updated_at) VALUES
      ('b1','pro','premium',${now}),
      ('b2','pro','premium',${now}),
      ('b3','pro','premium',${now}),
      ('b4','pro','premium',${now});
    INSERT INTO agent(id,board_id,name,created_at) VALUES
      ('a1','b1','Codex',${now}),
      ('a2','b2','Claude',${now}),
      ('a3','b3','Gemini',${now}),
      ('a4','b4','OtherAI',${now});
    INSERT INTO legal_acceptance(user_id, kind, version, accepted_at)
      SELECT u.id, l.kind, max(l.version), ${now}
      FROM user u CROSS JOIN legal_document l
      GROUP BY u.id, l.kind;
  `);
  const db = localDatabase(sqlite);
  return { sqlite, db, now };
}

function bindOps(
  db: ReturnType<typeof localDatabase>,
  actor: { boardId: string; agentId: string },
): TaskOperations {
  return {
    inbox: () => agentInbox(db, actor),
    appliedInstructions: (hook, target) => resolveHookInstructions(db, actor, hook, target),
    pendingActions: (page) => getPendingActions(db, actor, page),
    hasPendingReplies: () => hasPendingReplies(db, actor),
    schedules: (enabled) => listSchedules(db, actor, enabled),
    saveSchedule: (change) => saveSchedule(db, actor, change),
    cancelScheduledRun: (id, version, assignmentVersion) => cancelScheduledRun(db, actor, id, version, assignmentVersion),
    getInstructions: (scope) => getInstructions(db, actor, scope),
    updateInstructionsBatch: (change) => updateInstructionsBatch(db, actor, change),
    updateInstructions: (change) => updateInstructions(db, actor, change),
    instructionHistory: (scope) => listInstructionHistory(db, actor, scope),
    projects: () => listProjects(db, actor),
    saveProject: async (change, id) => {
      const p = await saveProject(db, actor, change, id);
      return { id: p.id, name: p.name, color: p.color };
    },
    list: (params) => listTasks(db, actor, params),
    listIntake: (after) => listIntake(db, actor, after),
    routeIntake: (id, change) => routeIntake(db, actor, id, change),
    get: (id) => detail(db, actor, id),
    getState: (id) => taskLatestKind(db, actor, id),
    proposeWork: async () => {
      throw new Error("unused");
    },
    attachments: async () => ({ items: [], nextCursor: null }),
    attachment: async () => {
      throw new Error("unused");
    },
    submitArtifact: async () => {
      throw new Error("unused");
    },
    proposeFollowup: async () => {
      throw new Error("unused");
    },
    write: (change, id) => writeTask(db, actor, change, id),
    record: (id, action, body) => recordEvent(db, actor, id, action, body),
    errorStatus: taskErrorStatus,
  };
}

async function rpc(ops: TaskOperations, method: string, params: object = {}) {
  const res = await handleMcp(
    new Request("https://taka.example.test/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
    ops,
  );
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "private, no-store");
  return res.json();
}

test("MCP Prompts・Resources が実 DB の所有・共有権限（viewer/editor）・他ボード隔離と一致する", async (t) => {
  const { db, sqlite } = createFixture(t);
  const owner = { boardId: "b1", userId: "u1" };
  const editorUser = { boardId: "b2", userId: "u2" };
  const viewerUser = { boardId: "b3", userId: "u3" };

  // Board-level instructions for owner only (must never leak to shared member AIs)
  await updateInstructions(db, owner, { version: 0, instructions: "所有者ボード専用ルール" });
  const sharedProj = await saveProject(db, owner, { name: "共有開発", color: "#205bda" });
  const privateProj = await saveProject(db, owner, { name: "非公開メモ", color: "#15803d" });

  // Share sharedProj with editor (u2) and viewer (u3)
  const origin = "https://taka.example.test";
  const editorInvite = await createInviteLink(db, owner, sharedProj.id, { role: "editor" }, { origin });
  await acceptInviteToken(
    db,
    editorUser,
    { token: editorInvite.url.split("/invite/")[1]! },
    { email: "suzuki@example.test", emailVerified: true },
  );
  const viewerInvite = await createInviteLink(db, owner, sharedProj.id, { role: "viewer" }, { origin });
  await acceptInviteToken(
    db,
    viewerUser,
    { token: viewerInvite.url.split("/invite/")[1]! },
    { email: "tanaka@example.test", emailVerified: true },
  );

  // Create tasks: one in sharedProj assigned to a1, one private in privateProj
  const sharedTask = await saveRequest(db, owner, {
    requestId: randomUUID(),
    title: "共有タスクの確認",
    description: "詳細",
    projectId: sharedProj.id,
  });
  await assignTask(db, owner, sharedTask.id, { agentId: "a1", assignmentVersion: 0 });

  const privateTask = await saveRequest(db, owner, {
    requestId: randomUUID(),
    title: "非公開タスク",
    description: "秘密",
    projectId: privateProj.id,
  });

  // Create an enabled schedule and a disabled schedule on owner's board
  const activeSched = await saveSchedule(db, { boardId: "b1", agentId: "a1" }, {
    title: "毎朝レビュー",
    brief: { goal: "確認", work: "巡回", done: "報告" },
    time_zone: "Asia/Tokyo",
    rule: { frequency: "daily", hour: 9, minute: 0 },
  });
  const pausedSched = await saveSchedule(db, { boardId: "b1", agentId: "a1" }, {
    title: "停止中の定期",
    brief: { goal: "確認", work: "巡回", done: "報告" },
    time_zone: "Asia/Tokyo",
    rule: { frequency: "daily", hour: 10, minute: 0 },
  });
  await saveSchedule(db, { boardId: "b1", agentId: "a1" }, {
    schedule_id: pausedSched.id,
    version: pausedSched.version,
    enabled: false,
  });

  const ownerAiOps = bindOps(db, { boardId: "b1", agentId: "a1" });
  const editorAiOps = bindOps(db, { boardId: "b2", agentId: "a2" });
  const viewerAiOps = bindOps(db, { boardId: "b3", agentId: "a3" });
  const outsiderAiOps = bindOps(db, { boardId: "b4", agentId: "a4" });

  // Owner AI reads all static resources
  const ownerInst = JSON.parse(
    (await rpc(ownerAiOps, "resources/read", { uri: "taka://instructions/active" })).result.contents[0].text,
  );
  assert.equal(ownerInst.instructions, "所有者ボード専用ルール");

  const editorInst = JSON.parse(
    (await rpc(editorAiOps, "resources/read", { uri: "taka://instructions/active" })).result.contents[0].text,
  );
  assert.equal(editorInst.instructions, "");

  const ownerPending = JSON.parse(
    (await rpc(ownerAiOps, "resources/read", { uri: "taka://pending-actions" })).result.contents[0].text,
  );
  assert.ok(ownerPending.actions.some((a: { id: string }) => a.id === sharedTask.id));

  const viewerPending = JSON.parse(
    (await rpc(viewerAiOps, "resources/read", { uri: "taka://pending-actions" })).result.contents[0].text,
  );
  assert.equal(viewerPending.actions.length, 0);

  const editorProjects = JSON.parse(
    (await rpc(editorAiOps, "resources/read", { uri: "taka://projects" })).result.contents[0].text,
  );
  assert.ok(
    editorProjects.projects.some(
      (p: { id: string; shared?: boolean; role?: string }) =>
        p.id === sharedProj.id && p.shared === true && p.role === "editor",
    ),
  );
  assert.equal(
    editorProjects.projects.some((p: { id: string }) => p.id === privateProj.id),
    false,
  );

  const ownerSchedules = JSON.parse(
    (await rpc(ownerAiOps, "resources/read", { uri: "taka://schedules/active" })).result.contents[0].text,
  );
  assert.equal(ownerSchedules.schedules.length, 1);
  assert.equal(ownerSchedules.schedules[0].id, activeSched.id);

  // Task resource template by ID & #number respects shared viewer access & blocks outsider/private
  const numRow = sqlite.prepare("SELECT number FROM task_number WHERE task_id = ?").get(sharedTask.id) as { number: number } | undefined;
  assert.ok(numRow && numRow.number > 0);
  const sharedByNum = JSON.parse(
    (await rpc(ownerAiOps, "resources/read", { uri: `taka://tasks/${numRow.number}` })).result.contents[0].text,
  );
  assert.equal(sharedByNum.id, sharedTask.id);

  const viewerShared = JSON.parse(
    (await rpc(viewerAiOps, "resources/read", { uri: `taka://tasks/${sharedTask.id}` })).result.contents[0].text,
  );
  assert.equal(viewerShared.id, sharedTask.id);

  const viewerPrivate = await rpc(viewerAiOps, "resources/read", { uri: `taka://tasks/${privateTask.id}` });
  assert.ok(viewerPrivate.error);

  const outsiderShared = await rpc(outsiderAiOps, "resources/read", { uri: `taka://tasks/${sharedTask.id}` });
  assert.ok(outsiderShared.error);
});

test("W12 MCP接続設定 UI が @taka/mcp/capabilities の正本と規約（左帯なし・44px操作・コピー通知）を満たす", () => {
  const boardTs = readFileSync(join(appDir, "src/ui/board.ts"), "utf8");
  const settingsJs = readFileSync(join(appDir, "../docs/mockups/settings.js"), "utf8");
  const boardCss = readFileSync(join(appDir, "public/live/board.css"), "utf8");

  assert.match(boardTs, /from "@taka\/mcp\/capabilities"/);
  assert.match(boardTs, /takaMcpCapabilities:/);
  assert.equal(mcpPromptCatalog.length, 4);
  assert.equal(mcpResourceCatalog.length, 4);
  assert.equal(mcpResourceTemplateCatalog.length, 1);

  assert.match(settingsJs, /function mcpCapabilitiesSection\(\)/);
  assert.match(settingsJs, /\$\{mcpCapabilitiesSection\(\)\}/);
  assert.match(settingsJs, /data-mcp-capabilities/);
  assert.equal((settingsJs.match(/data-action="copy-mcp-cap"/g) ?? []).length, 2);
  assert.match(settingsJs, /if \(action === "copy-mcp-cap"\)/);
  assert.match(settingsJs, /window\.takaToast\?\.success\(`\$\{value\} をコピーしました。`/);

  assert.match(boardCss, /\.mcp-cap-item\s*\{/);
  assert.match(boardCss, /\.mcp-cap-copy\s*\{[^}]*min-width:\s*44px;[^}]*min-height:\s*44px;/);
  assert.match(boardCss, /body:has\(#mobile-sky\[data-light="night"\]\)\s+\.mcp-cap-item/);
});
