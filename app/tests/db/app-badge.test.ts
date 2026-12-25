import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { runInNewContext } from "node:vm";
import { migrateDomain } from "../../scripts/domain.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import {
  boardSnapshot,
  completeOwnTask,
  controlTask,
  pendingTodoBadgeCount,
  recordEvent,
  saveRequest,
  snoozeQuestion,
  writeTask,
} from "../../src/server/tasks/service.ts";
import { proposeFollowup } from "../../src/server/tasks/followups.ts";
import { proposeWork } from "../../src/server/tasks/collaboration.ts";
import { manageSchedule } from "../../src/server/schedules/service.ts";
import { clearDeviceBadge } from "../../public/live/push-device.js";

const owner = { boardId: "b", userId: "u" };
const other = { boardId: "c", userId: "v" };
const agent = { boardId: "b", agentId: "a" };
const otherAgent = { boardId: "c", agentId: "a2" };

function fixture(t: TestContext) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec(`
    CREATE TABLE session(userId TEXT);
    CREATE TABLE user(id TEXT PRIMARY KEY,email TEXT);
    INSERT INTO user VALUES ('u','u@example.test'), ('v','v@example.test');
  `);
  migrateDomain(sqlite);
  sqlite.exec(`
    INSERT INTO board VALUES ('b','u',0), ('c','v',0);
    INSERT INTO agent(id,board_id,name,created_at) VALUES ('a','b','AI',0), ('a2','c','OtherAI',0);
  `);
  return { sqlite, db: localDatabase(sqlite) };
}

function clientBadgeTotal(
  snapshot: Awaited<ReturnType<typeof boardSnapshot>>,
  now: Date,
) {
  const snoozed = new Set(snapshot.snoozed.map((s) => s.questionId));
  const nowMs = now.getTime();
  let n = 0;
  let decisions = 0;
  for (const row of snapshot.tasks) {
    if (
      row.status === "waiting_for_input" &&
      row.latestKind === "question" &&
      row.latestEventId &&
      !snoozed.has(row.latestEventId)
    ) {
      n++;
    } else if (
      row.assignedToOwner &&
      row.status === "pending" &&
      !row.blockedBy.length &&
      (!row.scheduledAt || row.scheduledAt.getTime() <= nowMs)
    ) {
      n++;
    }
    if (row.pendingProposal || row.pendingFollowup) decisions++;
  }
  return n + decisions;
}

test("app-badge.js は正規化・重複抑止・0件クリア・例外耐性・clear後の再同期を正しく扱う", async () => {
  const calls: string[] = [];
  let shouldThrow = false;
  const navigator = {
    async setAppBadge(n?: number) {
      if (shouldThrow) throw Error("blocked");
      calls.push("set:" + n);
    },
    async clearAppBadge() {
      if (shouldThrow) throw Error("blocked");
      calls.push("clear");
    },
  };
  const window: Record<string, unknown> = {};
  runInNewContext(readFileSync("public/live/app-badge.js", "utf8"), {
    window,
    navigator,
  });
  const badge = window.takaAppBadge as {
    normalize: (v: unknown) => number;
    sync: (n: number, nav?: unknown) => Promise<number>;
    clear: (nav?: unknown) => Promise<void>;
  };

  assert.equal(badge.normalize(3.9), 3);
  assert.equal(badge.normalize(-2), 0);
  assert.equal(badge.normalize(Number.NaN), 0);
  assert.equal(badge.normalize("5"), 0);

  await badge.sync(2);
  await badge.sync(2); // duplicate suppressed
  await badge.sync(0);
  await badge.sync(0); // duplicate suppressed
  await badge.sync(1);
  await badge.clear();
  await badge.sync(1); // re-applied after clear
  assert.deepEqual(calls, ["set:2", "clear", "set:1", "clear", "set:1"]);

  // Fallback to setAppBadge(0) when clearAppBadge is absent.
  const setOnlyCalls: number[] = [];
  await badge.sync(0, {
    setAppBadge: async (n: number) => {
      setOnlyCalls.push(n);
    },
  });
  assert.deepEqual(setOnlyCalls, [0]);

  // Unsupported and rejecting implementations never throw.
  await badge.sync(4, {});
  shouldThrow = true;
  await badge.sync(5);
  await badge.clear();
});

test("clearDeviceBadge は Badging API 非対応や例外でも安全に完了する", async () => {
  await assert.doesNotReject(() => clearDeviceBadge());
});

test("pendingTodoBadgeCount は質問・スヌーズ・自分担当・先行待ち・予定時刻・提案を正確に集計し boardSnapshot と一致する", async (t) => {
  const { db } = fixture(t);
  const now = new Date();

  // AI agent cannot query owner badge count.
  await assert.rejects(() => pendingTodoBadgeCount(db, agent, now), /許可/);
  assert.equal(await pendingTodoBadgeCount(db, owner, now), 0);

  // Other board's pending question must not leak into owner's badge count.
  const foreign = await writeTask(db, otherAgent, { title: "別ボード質問" });
  const foreignClaim = await recordEvent(db, otherAgent, foreign.id, "claim", { assignedOnly: false });
  await recordEvent(db, otherAgent, foreign.id, "questions", {
    version: foreignClaim.version,
    message: "他人の質問",
  });
  assert.equal(await pendingTodoBadgeCount(db, owner, now), 0);
  assert.equal(await pendingTodoBadgeCount(db, other, now), 1);

  // 1. Unanswered question -> +1
  const q1 = await writeTask(db, agent, { title: "確認待ち1" });
  const q1Claim = await recordEvent(db, agent, q1.id, "claim", { assignedOnly: false });
  const q1Asked = await recordEvent(db, agent, q1.id, "questions", {
    version: q1Claim.version,
    message: "進めてよいですか？",
  });
  assert.equal(await pendingTodoBadgeCount(db, owner, now), 1);

  // Snoozing until after `now` excludes the question; expired snooze includes it.
  const snoozeUntil = now.getTime() + 10 * 60_000;
  await snoozeQuestion(db, owner, {
    questionId: q1Asked.latestEventId,
    until: snoozeUntil,
  });
  assert.equal(await pendingTodoBadgeCount(db, owner, now), 0);
  assert.equal(
    await pendingTodoBadgeCount(db, owner, new Date(snoozeUntil)),
    1,
  );

  // Un-snooze q1 so it counts again (+1).
  await snoozeQuestion(db, owner, { questionId: q1Asked.latestEventId, until: null });

  // 2. Owner-assigned immediate task (+1) and blocked owner-assigned task (+0).
  const blocker = await writeTask(db, agent, { title: "先行タスク" });
  const ownReady = await saveRequest(db, owner, {
    title: "自分担当（即時）",
    description: "確認する",
    assignedToOwner: true,
    requestId: crypto.randomUUID(),
  });
  await saveRequest(db, owner, {
    title: "自分担当（先行待ち）",
    description: "先行が終わったら",
    assignedToOwner: true,
    dependencyIds: [blocker.id],
    requestId: crypto.randomUUID(),
  });

  // Future scheduled owner task (+0 before scheduledAt, +1 at scheduledAt).
  const scheduleBase = new Date("2028-06-16T01:00:00Z"); // 10:00 JST
  const futurePlan = await manageSchedule(
    db,
    owner,
    {
      title: "未来の自分担当定期",
      brief: { goal: "確認", work: "定期チェック", done: "記録" },
      time_zone: "Asia/Tokyo",
      rule: { frequency: "daily", hour: 11, minute: 0 },
      assignee: "owner",
    },
    scheduleBase,
  );

  // 3. Pending followup proposal (+1).
  const workTask = await writeTask(db, agent, { title: "作業中タスク" });
  const workClaim = await recordEvent(db, agent, workTask.id, "claim", { assignedOnly: false });
  await proposeFollowup(db, agent, workTask.id, {
    title: "次の依頼案",
    description: "追加で実施します",
    reason: "追加検証が必要",
  });

  const snapNow = await boardSnapshot(db, owner);
  const futureRun = snapNow.tasks.find((item) => item.scheduleId === futurePlan.id);
  assert.ok(futureRun?.scheduledAt);
  const beforeFuture = new Date(futureRun.scheduledAt.getTime() - 1000);
  const atFuture = new Date(futureRun.scheduledAt.getTime());

  // Verify exact parity with boardSnapshot before scheduledAt (q1 + ownReady + followup = 3).
  assert.equal(await pendingTodoBadgeCount(db, owner, beforeFuture), 3);
  assert.equal(clientBadgeTotal(snapNow, beforeFuture), 3);

  // Verify time boundary at scheduledAt (+futureRun = 4).
  assert.equal(await pendingTodoBadgeCount(db, owner, atFuture), 4);
  assert.equal(clientBadgeTotal(snapNow, atFuture), 4);

  // Replying to q1, completing ownReady, and cancelling futureRun reduces count.
  await recordEvent(db, owner, q1.id, "replies", {
    version: q1Asked.version,
    questionId: q1Asked.latestEventId,
    message: "進めてください",
  });
  await completeOwnTask(db, owner, ownReady.id, {
    assignmentVersion: ownReady.assignmentVersion,
    message: "完了",
  });
  await controlTask(db, owner, futureRun.id, "cancel", { version: futureRun.version });

  // Also test pending work_proposal (+1) combined with pendingFollowup on the same task -> counts once.
  const prop = await proposeWork(db, agent, workTask.id, {
    version: workClaim.version,
    reason: "別アプローチ提案",
    steps: [
      { title: "手順1", description: "案Aを検証する" },
      { title: "手順2", description: "案Bへ切り替える" },
    ],
  });
  assert.ok(prop);
  const snapAfter = await boardSnapshot(db, owner);
  assert.equal(await pendingTodoBadgeCount(db, owner, atFuture), 1);
  assert.equal(clientBadgeTotal(snapAfter, atFuture), 1);

  // Cancelled question is excluded.
  const q2 = await writeTask(db, agent, { title: "中止予定質問" });
  const q2Claim = await recordEvent(db, agent, q2.id, "claim", { assignedOnly: false });
  const q2Asked = await recordEvent(db, agent, q2.id, "questions", {
    version: q2Claim.version,
    message: "確認",
  });
  assert.equal(await pendingTodoBadgeCount(db, owner, atFuture), 2);
  await controlTask(db, owner, q2.id, "cancel", { version: q2Asked.version });
  assert.equal(await pendingTodoBadgeCount(db, owner, atFuture), 1);
});
