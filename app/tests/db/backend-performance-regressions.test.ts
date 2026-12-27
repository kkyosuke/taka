import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { migrateDomain } from "../../scripts/domain.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import { healthQueries } from "../../src/server/health.ts";
import { deliverPending } from "../../src/server/notifications/delivery.ts";
import { pendingEventPush } from "../../src/server/notifications/event-push.ts";
import { pendingMemberPush } from "../../src/server/notifications/member-push.ts";
import { overdueOccurrences, pendingSchedulePush } from "../../src/server/notifications/schedule-push.ts";
import { reclaimExpiredLiveSessions } from "../../src/server/plans/service.ts";
import { listSchedules, saveSchedule, scheduleCalendar } from "../../src/server/schedules/service.ts";
import { agentInbox, getPendingActions } from "../../src/server/tasks/inbox.ts";
import { runInstructionLearningOnComplete } from "../../src/server/tasks/instruction-learning.ts";
import { saveProject } from "../../src/server/tasks/projects.ts";
import {
  assignTask,
  boardSnapshot,
  listTasksQuery,
  maskSharedRowsWithDb,
  recordEvent,
  writeTask,
} from "../../src/server/tasks/service.ts";

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

type CapturedQuery = { sql: string; plan: string[] };

function createPerfFixture(t: TestContext) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec(`
    CREATE TABLE session(userId TEXT);
    CREATE TABLE user(
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL DEFAULT 'User',
      email TEXT NOT NULL,
      emailVerified INTEGER NOT NULL DEFAULT 1,
      createdAt TEXT NOT NULL DEFAULT '2025-01-01T00:00:00.000Z'
    );
    INSERT INTO user(id,name,email,emailVerified) VALUES
      ('u1','OwnerA','u1@example.test',1),
      ('u2','MemberB','u2@example.test',1);
  `);
  migrateDomain(sqlite);
  sqlite.exec(`
    INSERT INTO board VALUES('b1','u1',0),('b2','u2',0);
    INSERT INTO agent(id,board_id,name,created_at,route_intake,manage_projects) VALUES
      ('a1','b1','AI-A',0,1,1),
      ('a2','b2','AI-B',0,1,1);
    INSERT INTO board_plan(board_id,plan_id,tier,plan_tier,updated_at) VALUES
      ('b1','pro','pro','pro',0),
      ('b2','pro','pro','pro',0);
    INSERT INTO legal_acceptance(user_id,kind,version,accepted_at)
      SELECT u.id, l.kind, max(l.version), 1000
      FROM user u CROSS JOIN legal_document l
      GROUP BY u.id, l.kind;
  `);

  const capturedSql: string[] = [];
  const rawPrepare = sqlite.prepare.bind(sqlite);
  const proxy = new Proxy(sqlite, {
    get(target, prop, receiver) {
      if (prop === "prepare") {
        return (sqlText: string) => {
          const stmt = rawPrepare(sqlText);
          if (/^\s*(?:SELECT|WITH|INSERT|UPDATE|DELETE)\b/i.test(sqlText) && !/^\s*EXPLAIN\b/i.test(sqlText)) {
            capturedSql.push(sqlText);
          }
          return stmt;
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const baseDb = localDatabase(proxy);
  let roundTrips = 0;
  let inBatch = false;
  const wrapBuilder = <T extends object>(obj: T): T =>
    new Proxy(obj, {
      get(bTarget, bProp, bReceiver) {
        if (bProp === "then") {
          return (...thenArgs: unknown[]) => {
            if (!inBatch) roundTrips++;
            return (bTarget as unknown as { then: (...a: unknown[]) => unknown }).then(...thenArgs);
          };
        }
        const val = Reflect.get(bTarget, bProp, bReceiver);
        if (typeof val !== "function") return val;
        return (...args: unknown[]) => {
          const res = val.apply(bTarget, args);
          return res && typeof res === "object" && "then" in res ? wrapBuilder(res) : res;
        };
      },
    });
  const db = new Proxy(baseDb, {
    get(target, prop, receiver) {
      if (prop === "batch") {
        return async (queries: readonly unknown[]) => {
          roundTrips++;
          inBatch = true;
          try {
            return await target.batch(queries as Parameters<typeof baseDb.batch>[0]);
          } finally {
            inBatch = false;
          }
        };
      }
      if (prop === "select" || prop === "insert" || prop === "update" || prop === "delete") {
        return (...args: unknown[]) => {
          const builder = (target[prop] as (...a: unknown[]) => unknown)(...args);
          return builder && typeof builder === "object" ? wrapBuilder(builder) : builder;
        };
      }
      const val = Reflect.get(target, prop, receiver);
      return typeof val === "function" ? val.bind(target) : val;
    },
  });

  const trace = async <T>(fn: () => Promise<T>) => {
    const startQ = capturedSql.length;
    const startRt = roundTrips;
    const result = await fn();
    const queries: CapturedQuery[] = capturedSql.slice(startQ).map((sqlText) => {
      const planRows = rawPrepare("EXPLAIN QUERY PLAN " + sqlText).all() as { detail: string }[];
      return { sql: sqlText, plan: planRows.map((row) => row.detail) };
    });
    return {
      result,
      queries,
      roundTrips: roundTrips - startRt,
    };
  };

  return { sqlite, db, trace };
}

test("1. overdueOccurrences は task 全件スキャンせず MULTI-INDEX OR（task_schedule_due_idx / task_step_start_idx）を使う", async (t) => {
  const { db, trace } = createPerfFixture(t);
  const now = Date.UTC(2026, 6, 10, 12, 0, 0);
  const slot = overdueOccurrences(db, now);
  const { queries } = await trace(async () => await db.select().from(slot));
  assert.equal(queries.length, 1);
  const planText = queries[0]!.plan.join("\n");
  assert.doesNotMatch(planText, /\bSCAN task\b/, `Unexpected full scan of task:\n${planText}`);
  assert.match(planText, /task_schedule_due_idx/, `Expected task_schedule_due_idx:\n${planText}`);
  assert.match(planText, /task_step_start_idx/, `Expected task_step_start_idx:\n${planText}`);
});

test("2. 共有メンバー通知クエリは event_kind_time_idx / due_at 索引を使い、completion/schedule_start で task_state を不要 JOIN しない", async (t) => {
  const { db, trace } = createPerfFixture(t);
  const now = Date.UTC(2026, 6, 10, 12, 0, 0);

  const memberPush = await trace(() => pendingMemberPush(db, now));
  assert.equal(memberPush.roundTrips, 1, `pendingMemberPush should run in 1 db.batch, got ${memberPush.roundTrips}`);
  const deletePushPlan = memberPush.queries.find((q) => q.sql.includes("delete from \"member_push_delivery\""))?.plan.join("\n") ?? "";
  assert.match(deletePushPlan, /member_push_due_at_idx/, `Expected member_push_due_at_idx:\n${deletePushPlan}`);

  const eventPushQueries = memberPush.queries.filter((q) => q.sql.includes("insert into \"member_push_delivery\"") && q.sql.includes("\"task_event\""));
  assert.equal(eventPushQueries.length, 3);
  for (const q of eventPushQueries) {
    const planText = q.plan.join("\n");
    assert.match(planText, /event_kind_time_idx/, `Expected event_kind_time_idx:\n${planText}`);
  }
  const withStatePush = eventPushQueries.filter((q) => q.sql.includes("\"task_state\""));
  assert.equal(withStatePush.length, 1, `Only question push should join task_state, got ${withStatePush.length}`);

  const emailRun = await trace(() =>
    deliverPending(db, {
      origin: "https://taka.example.test",
      authSchema: "local",
      now: () => now,
      send: async () => {},
    }),
  );
  const memberEventEmails = emailRun.queries.filter((q) => q.sql.includes("insert into \"member_notification_delivery\"") && q.sql.includes("\"task_event\""));
  assert.equal(memberEventEmails.length, 3);
  for (const q of memberEventEmails) {
    const planText = q.plan.join("\n");
    assert.match(planText, /event_kind_time_idx/, `Expected event_kind_time_idx:\n${planText}`);
  }
  const withStateEmail = memberEventEmails.filter((q) => q.sql.includes("\"task_state\""));
  assert.equal(withStateEmail.length, 1, `Only question email should join task_state, got ${withStateEmail.length}`);

  const schedPush = await trace(() => pendingSchedulePush(db, now));
  assert.equal(schedPush.roundTrips, 1, `pendingSchedulePush should run in 1 db.batch, got ${schedPush.roundTrips}`);

  const evPush = await trace(() => pendingEventPush(db, now));
  assert.equal(evPush.roundTrips, 1, `pendingEventPush should run in 1 db.batch, got ${evPush.roundTrips}`);
});

test("3. agentInbox と getPendingActions は共有プロジェクトを task_project_idx で限定取得し、自ボード二重走査しない", async (t) => {
  const { sqlite, db, trace } = createPerfFixture(t);
  const ownerA = { boardId: "b1", userId: "u1" };
  const aiB = { boardId: "b2", agentId: "a2" };
  const now = new Date(Date.UTC(2026, 6, 10, 12, 0, 0));

  const sharedProj = await saveProject(db, ownerA, { name: "共有プロジェクト", color: "#3b82f6" });
  sqlite.prepare(
    "INSERT INTO project_member(project_id, board_id, user_id, role, joined_at, updated_at) VALUES (?, 'b1', 'u2', 'editor', ?, ?)",
  ).run(sharedProj.id, now.getTime(), now.getTime());

  // Create own task on b2 (assigned to a2) and shared task on b1
  const ownerB = { boardId: "b2", userId: "u2" };
  const ownTask = await writeTask(db, aiB, { title: "自ボード作業" });
  await assignTask(db, ownerB, ownTask.id, { agentId: "a2", assignmentVersion: 0 });
  const sharedTask = await writeTask(db, { boardId: "b1", agentId: "a1" }, { title: "共有作業", projectId: sharedProj.id });
  assert.ok(ownTask.id && sharedTask.id);

  const inboxTrace = await trace(() => agentInbox(db, aiB, now));
  assert.equal(inboxTrace.result.assigned_ready, 1);
  // Batch 2 should query ONLY shared projects using task_project_idx (never re-querying instruction_revision)
  const batch2Queries = inboxTrace.queries.filter((q) => q.sql.includes("json_each") && q.sql.includes("\"task\""));
  assert.ok(batch2Queries.length >= 1, "Expected shared-only query in Batch 2");
  for (const q of batch2Queries) {
    const planText = q.plan.join("\n");
    assert.match(planText, /task_project_idx/, `Expected task_project_idx for shared inbox:\n${planText}`);
  }
  const instVersionQueries = inboxTrace.queries.filter((q) => q.sql.includes("instruction_revision"));
  assert.equal(instVersionQueries.length, 1, "agentInbox must not re-query instruction_revision in Batch 2");

  const pageTrace = await trace(() => getPendingActions(db, aiB, { limit: 10, offset: 0 }, now));
  assert.equal(pageTrace.result.actions.length, 1);
  const sharedActionQueries = pageTrace.queries.filter((q) => q.sql.includes("json_each") && q.sql.includes("\"task\""));
  assert.ok(sharedActionQueries.length >= 1);
  for (const q of sharedActionQueries) {
    const planText = q.plan.join("\n");
    assert.match(planText, /task_project_idx/, `Expected task_project_idx for shared actions:\n${planText}`);
  }
  const actionInstQueries = pageTrace.queries.filter((q) => q.sql.includes("instruction_revision"));
  assert.equal(actionInstQueries.length, 1, "getPendingActions must not re-query instruction_revision in Batch 2");

  // Verify offset > 0 pagination merges own and shared tasks accurately
  const ownTask2 = await writeTask(db, aiB, { title: "自ボード作業2", priority: "low" });
  await assignTask(db, ownerB, ownTask2.id, { agentId: "a2", assignmentVersion: 0 });
  const full = await getPendingActions(db, aiB, { limit: 10, offset: 0 }, now);
  assert.equal(full.actions.length, 2);
  const page0 = await getPendingActions(db, aiB, { limit: 1, offset: 0 }, now);
  const page1 = await getPendingActions(db, aiB, { limit: 1, offset: 1 }, now);
  const page2 = await getPendingActions(db, aiB, { limit: 1, offset: 2 }, now);
  assert.equal(page0.actions[0]?.id, full.actions[0]?.id);
  assert.equal(page0.nextOffset, 1);
  assert.equal(page1.actions[0]?.id, full.actions[1]?.id);
  assert.equal(page1.nextOffset, null);
  assert.equal(page2.actions.length, 0);
});

test("4. listTasksQuery と healthQueries は waitingScheduledChild を停滞候補のみへ CASE 短絡する", async (t) => {
  const { db } = createPerfFixture(t);
  const now = new Date(Date.UTC(2026, 6, 10, 12, 0, 0));
  const listSql = listTasksQuery(db, { boardId: "b1", userId: "u1" }, new URLSearchParams(), undefined, true, false, now).toSQL().sql;
  assert.match(
    listSql,
    /CASE WHEN .*status.*= 'in_progress'.*paused.*= 0.*THEN .*ELSE 0 END/is,
    `listTasksQuery must short-circuit waitingScheduledChild:\n${listSql}`,
  );
  const healthSql = healthQueries(db, now).active.toSQL().sql;
  assert.match(
    healthSql,
    /CASE WHEN .*status.*= 'in_progress'.*paused.*= 0.*THEN .*ELSE 0 END/is,
    `healthQueries.active must short-circuit waitingScheduledChild:\n${healthSql}`,
  );
});

test("5. maskSharedRowsWithDb は 50 件超の参照を単一 db.batch で解決し、boardSnapshot は協調クエリを直列化しない", async (t) => {
  const { sqlite, db, trace } = createPerfFixture(t);
  const ownerA = { boardId: "b1", userId: "u1" };
  const ownerB = { boardId: "b2", userId: "u2" };
  const now = new Date(Date.UTC(2026, 6, 10, 12, 0, 0));
  const proj = await saveProject(db, ownerA, { name: "共有プロジェクト", color: "#3b82f6" });
  sqlite.prepare(
    "INSERT INTO project_member(project_id, board_id, user_id, role, joined_at, updated_at) VALUES (?, 'b1', 'u2', 'editor', ?, ?)",
  ).run(proj.id, now.getTime(), now.getTime());

  // Build a synthetic shared row with 110 missing dependency refs (3 chunks of 50)
  const fakeRefs = Array.from({ length: 110 }, (_, i) => `missing-ref-${i}`);
  const row = (await listTasksQuery(db, ownerA, new URLSearchParams(), undefined, true, false, now))[0];
  assert.equal(row, undefined);
  await writeTask(db, { boardId: "b1", agentId: "a1" }, { title: "共有タスク", projectId: proj.id });
  const [listed] = await listTasksQuery(db, ownerA, new URLSearchParams(), undefined, true, false, now);
  assert.ok(listed);
  const synthetic = { ...listed, dependencyIds: fakeRefs };
  const maskTrace = await trace(() => maskSharedRowsWithDb(db, [synthetic]));
  assert.equal(maskTrace.roundTrips, 1, `maskSharedRowsWithDb should batch all 3 chunks in 1 db.batch, got ${maskTrace.roundTrips}`);

  const snapTrace = await trace(() => boardSnapshot(db, ownerB, now));
  assert.ok(snapTrace.result.tasks.length >= 1);
  // RT1 (1) + sharedBatch/members/agents in parallel (3 batches) + resolveNames/maskSharedRows (0 when no unresolved names/missing refs)
  assert.ok(
    snapTrace.roundTrips <= 5,
    `boardSnapshot executed too many D1 round-trips (${snapTrace.roundTrips})`,
  );
});

test("6. scheduleCalendar と listSchedules は独立した読取クエリをバッチ化する", async (t) => {
  const { db, trace } = createPerfFixture(t);
  const ownerA = { boardId: "b1", userId: "u1" };
  const aiA = { boardId: "b1", agentId: "a1" };
  const now = new Date(Date.UTC(2026, 6, 10, 12, 0, 0));
  await saveSchedule(
    db,
    aiA,
    {
      title: "毎朝点検",
      brief: { goal: "確認", work: "点検", done: "報告" },
      time_zone: "Asia/Tokyo",
      rule: { frequency: "daily", hour: 9, minute: 0 },
      workflow: { overlap: "parallel", depends_on: [], steps: [] },
    },
    now,
  );

  const calTrace = await trace(() => scheduleCalendar(db, ownerA, { month: "2026-07" }, now));
  assert.ok(Object.keys(calTrace.result.days).length > 0);
  // batch(ownRows, shared) (1) + batch(agentRows, taskRows) (2)
  assert.ok(
    calTrace.roundTrips <= 3,
    `scheduleCalendar executed too many D1 round-trips (${calTrace.roundTrips})`,
  );

  const listTrace = await trace(() => listSchedules(db, ownerA, undefined, now));
  assert.equal(listTrace.result.length, 1);
  assert.equal(
    listTrace.roundTrips,
    1,
    `listSchedules (solo board, no member assignees) should run in 1 db.batch, got ${listTrace.roundTrips}`,
  );
});

test("7. reclaimExpiredLiveSessions は複数期限切れセッションを 1 回の db.batch で回収し、返金秒数を正確に反映する", async (t) => {
  const { sqlite, db, trace } = createPerfFixture(t);
  const nowMs = Date.UTC(2026, 6, 10, 12, 0, 0);
  sqlite.exec(`
    INSERT INTO board_live_usage(board_id, month, used_seconds, updated_at)
    VALUES ('b1', '2026-07', 240, ${nowMs - 60000});
    INSERT INTO live_session(id, board_id, user_id, expires_at, created_at, usage_month, reserved_seconds, consumed_at, lease_until)
    VALUES
      ('ls1', 'b1', 'u1', ${nowMs - 5000}, ${nowMs - 30000}, '2026-07', 120, NULL, NULL),
      ('ls2', 'b1', 'u1', ${nowMs - 5000}, ${nowMs - 30000}, '2026-07', 60, NULL, NULL),
      ('ls3', 'b1', 'u1', ${nowMs - 5000}, ${nowMs - 30000}, '2026-07', 60, ${nowMs - 20000}, ${nowMs - 1000});
  `);

  const reclaimTrace = await trace(() => reclaimExpiredLiveSessions(db, "b1", nowMs));
  // 1 SELECT + 1 db.batch for all 3 expired sessions = 2 round-trips total (was 4 round-trips)
  assert.equal(
    reclaimTrace.roundTrips,
    2,
    `reclaimExpiredLiveSessions should execute 1 SELECT + 1 batch, got ${reclaimTrace.roundTrips}`,
  );

  const usage = sqlite
    .prepare("SELECT used_seconds FROM board_live_usage WHERE board_id = 'b1' AND month = '2026-07'")
    .get() as { used_seconds: number };
  // ls1 (120s unconsumed) + ls2 (60s unconsumed) refunded -> 240 - 180 = 60s remaining (for consumed ls3)
  assert.equal(usage.used_seconds, 60);
  const rows = sqlite
    .prepare("SELECT id, actual_seconds, settled_at FROM live_session ORDER BY id")
    .all() as Array<{ id: string; actual_seconds: number; settled_at: number }>;
  assert.deepEqual(
    rows.map((r) => [r.id, r.actual_seconds, r.settled_at]),
    [
      ["ls1", 0, nowMs],
      ["ls2", 0, nowMs],
      ["ls3", 60, nowMs],
    ],
  );
});

test("8. runInstructionLearningOnComplete は重複 accepted() を省き、資格判定クエリをバッチ化する", async (t) => {
  const { sqlite, db, trace } = createPerfFixture(t);
  const aiA = { boardId: "b1", agentId: "a1" };
  const now = new Date(Date.UTC(2026, 6, 10, 12, 0, 0));
  sqlite.exec(`
    UPDATE board_plan SET plan_id = 'pro', tier = 'premium', plan_tier = 'premium' WHERE board_id = 'b1';
    INSERT INTO board_instruction_learning(board_id, mode, updated_at) VALUES ('b1', 'confirm', 1000);
  `);
  const created = await writeTask(db, aiA, { title: "完了タスク" });
  await recordEvent(db, aiA, created.id, "claim", { version: 0, assignedOnly: false });
  await recordEvent(db, aiA, created.id, "complete", { message: "完了", version: 1 });

  const learningTrace = await trace(() =>
    runInstructionLearningOnComplete(db, "b1", created.id, {}, { now }),
  );
  assert.equal(learningTrace.result, "unavailable");
  // batch(boardRow, planRow, setting, targetTask, changeReplies) (1) + consentStatus (1) = 2 round-trips!
  assert.equal(
    learningTrace.roundTrips,
    2,
    `runInstructionLearningOnComplete should run in 2 round-trips, got ${learningTrace.roundTrips}`,
  );
  const legalQueries = learningTrace.queries.filter((q) => q.sql.includes("legal_document"));
  assert.equal(legalQueries.length, 1, "accepted() must not duplicate consentStatus()");
});

test("9. 請求・アカウントルートは resolveSessionAccess / db.batch で同意＋取得を 1 バッチ化し、projects.ts は resolveAgentOwner を二重実行しない", () => {
  const routes = [
    "src/app/api/account/plan/route.ts",
    "src/app/api/billing/checkout/route.ts",
    "src/app/api/billing/invoices/route.ts",
    "src/app/api/billing/portal/route.ts",
    "src/app/api/billing/subscription/route.ts",
    "src/app/api/billing/sync/route.ts",
  ];
  for (const file of routes) {
    const src = readFileSync(join(appDir, file), "utf8");
    assert.match(src, /\bresolveSessionAccess\(/, file);
    assert.doesNotMatch(src, /\bresolveActor\(/, file);
  }

  const profileIconRouteSrc = readFileSync(join(appDir, "src/app/api/account/profile-icon/route.ts"), "utf8");
  assert.match(
    profileIconRouteSrc,
    /db\.batch\(\[\s*acceptedQuery\(db, \{ userId \}\),\s*userRestrictionQuery\(db, userId\),\s*profileIconQuery\(db, userId\),\s*\]\)/,
  );

  const pushTakeSrc = readFileSync(join(appDir, "src/app/api/tasks/[[...path]]/route.ts"), "utf8");
  assert.match(
    pushTakeSrc,
    /Promise\.all\(\[\s*takeScheduleNotice\(db, actor, input\),\s*pendingTodoBadgeCount\(db, actor\),\s*\]\)/,
  );

  const projectsSrc = readFileSync(join(appDir, "src/server/tasks/projects.ts"), "utf8");
  assert.match(projectsSrc, /resolveAgentProjectAccess\(db, actor, id, ownerCtx\)/);
});
