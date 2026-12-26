import assert from "node:assert/strict";
import { test } from "node:test";
import { readyPrerequisites } from "../../src/server/tasks/dependency-readiness.ts";

test("表示中の候補だけを重複なしで数え、実際に着手できる上位3件を返す", () => {
  const now = new Date("2026-12-18T08:00:00Z");
  type Row = Parameters<typeof readyPrerequisites>[0][number];
  const row = (id: string, change: Partial<Row> = {}): Row => ({
    id, status: "pending", blockedBy: [], scheduledAt: null, intake: false, assignedAgentId: null, ...change,
  });
  const tasks = [
    row("free"),
    row("due", { scheduledAt: now }),
    row("next-candidate"),
    row("reserved", { intake: true, assignedAgentId: "active" }),
    row("future", { scheduledAt: new Date(now.getTime() + 1) }),
    row("intake", { intake: true }),
    row("disabled", { assignedAgentId: "disabled-agent" }),
    row("completed", { status: "completed" }),
    row("cancelled", { status: "cancelled" }),
    row("working", { status: "in_progress" }),
    row("blocked", { blockedBy: ["missing"] }),
    row("child", { blockedBy: ["free", "free", "unknown", "blocked", "future", "intake", "disabled", "completed", "cancelled", "working", "due", "next-candidate", "reserved"] }),
    row("extra", { blockedBy: ["free", "reserved"] }),
    row("stopped-child", { status: "cancelled", blockedBy: ["free"] }),
  ];
  assert.deepEqual(readyPrerequisites(tasks, [{ id: "active", name: "担当AI" }], now), [
    { id: "free", count: 2, assignee: null },
    { id: "reserved", count: 2, assignee: "担当AI" },
    { id: "due", count: 1, assignee: null },
  ]);
  assert.deepEqual(readyPrerequisites(tasks, [], now), []);
  for (const excluded of ["future", "intake", "disabled", "completed", "cancelled", "working", "blocked", "missing"]) {
    const inputs = tasks.filter(({ id }) => id === excluded || id === "child");
    assert.deepEqual(readyPrerequisites(inputs, [{ id: "active", name: "担当AI" }], now), [], excluded);
  }
  assert.deepEqual(readyPrerequisites(tasks, [{ id: "active", name: "担当AI" }], new Date(now.getTime() - 1)).map(({ id }) => id), [
    "free", "reserved", "next-candidate",
  ]);
  const stepFuture = row("step-future", { stepStartAt: new Date(now.getTime() + 1) });
  const stepDue = row("step-due", { stepStartAt: now });
  const blockedByStep = row("blocked-by-step", { blockedBy: ["step-future", "step-due"] });
  assert.deepEqual(
    readyPrerequisites([stepFuture, stepDue, blockedByStep], [{ id: "active", name: "担当AI" }], now),
    [{ id: "step-due", count: 1, assignee: null }],
  );
});

test("readyPrerequisites はボード・プロジェクト単位で有効 AI を判定し閲覧専用の共有タスクを除外する", () => {
  const now = new Date("2026-12-18T08:00:00Z");
  type Row = Parameters<typeof readyPrerequisites>[0][number];
  const row = (id: string, change: Partial<Row> = {}): Row => ({
    id,
    boardId: "own-board",
    projectId: null,
    status: "pending",
    blockedBy: [],
    scheduledAt: null,
    intake: false,
    assignedAgentId: null,
    ...change,
  });
  const tasks = [
    row("own-pre"),
    row("own-child", { blockedBy: ["own-pre"] }),
    row("viewer-pre", { boardId: "owner-board", projectId: "shared-viewer", canEdit: false }),
    row("viewer-child", { boardId: "owner-board", projectId: "shared-viewer", canEdit: false, blockedBy: ["viewer-pre"] }),
    row("edit-pre", { boardId: "owner-board", projectId: "shared-edit", canEdit: true }),
    row("edit-child", { boardId: "owner-board", projectId: "shared-edit", canEdit: true, blockedBy: ["edit-pre"] }),
  ];
  // Own board has 0 active agents; owner-board has 1 native agent (and shared-edit has a proxy).
  const agents = [
    { id: "owner-ai", name: "所有者AI", boardId: "owner-board", proxyProjectId: null },
    { id: "proxy-ai", name: "代理AI", boardId: "owner-board", proxyProjectId: "shared-edit" },
  ];
  assert.deepEqual(readyPrerequisites(tasks, agents, now), [
    { id: "edit-pre", count: 1, assignee: null },
  ]);

  // Own board has 1 active agent, while owner-board has 0 agents -> only own-pre is available.
  assert.deepEqual(
    readyPrerequisites(tasks, [{ id: "own-ai", name: "自ボードAI", boardId: "own-board" }], now),
    [{ id: "own-pre", count: 1, assignee: null }],
  );
});
