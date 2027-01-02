import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { migrateDomain } from "../../scripts/domain.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import { claimableTasks } from "../../src/server/db/queries.ts";
import { health } from "../../src/server/health.ts";
import { boardPlanOverview } from "../../src/server/plans/service.ts";
import { saveSchedule } from "../../src/server/schedules/service.ts";
import { listAttachments } from "../../src/server/attachments/service.ts";
import { readPage } from "../../src/server/admin/read.ts";
import { agentInbox, getPendingActions } from "../../src/server/tasks/inbox.ts";
import { identify } from "../../src/server/admin/service.ts";
import { activeAgentAccess, resolveSessionAccess } from "../../src/server/tasks/identity.ts";
import { resolveHayateContexts } from "../../src/server/tasks/hayate-contexts.ts";
import { duplicateGroup, saveDuplicate } from "../../src/server/tasks/duplicates.ts";
import { followupDetail, proposeFollowup } from "../../src/server/tasks/followups.ts";
import { listIntake, routeIntake } from "../../src/server/tasks/intake.ts";
import {
  assignTask,
  boardSnapshot,
  completeOwnTask,
  controlTask,
  detail,
  listTasks,
  ownerTaskDetail,
  recordEvent,
  saveRequest,
  searchHistory,
  taskLatestKind,
  writeTask,
} from "../../src/server/tasks/service.ts";
import { listTodoNotices, markTodoNoticeRead } from "../../src/server/tasks/todo-notices.ts";

const ownerA = { boardId: "b1", userId: "u1" };
const aiA = { boardId: "b1", agentId: "a1" };
const aiB = { boardId: "b2", agentId: "a2" };

type CapturedQuery = { sql: string; plan: string[] };

function fixture(t: TestContext) {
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
      ('u1','A','u1@example.test',1),
      ('u2','B','u2@example.test',1);
  `);
  migrateDomain(sqlite);
  sqlite.exec(`
    INSERT INTO board VALUES('b1','u1',0),('b2','u2',0);
    INSERT INTO agent(id,board_id,name,created_at,route_intake) VALUES
      ('a1','b1','AI-A',0,1),
      ('a2','b2','AI-B',0,1);
  `);

  const captured: CapturedQuery[] = [];
  const rawPrepare = sqlite.prepare.bind(sqlite);
  const proxy = new Proxy(sqlite, {
    get(target, prop, receiver) {
      if (prop === "prepare") {
        return (sql: string) => {
          const stmt = rawPrepare(sql);
          if (/^\s*(?:SELECT|WITH|UPDATE)\b/i.test(sql) && !/^\s*EXPLAIN\b/i.test(sql)) {
            const planRows = rawPrepare("EXPLAIN QUERY PLAN " + sql).all() as { detail: string }[];
            captured.push({ sql, plan: planRows.map((row) => row.detail) });
          }
          return stmt;
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const db = localDatabase(proxy);

  const trace = async <T>(fn: () => Promise<T>): Promise<{ result: T; queries: CapturedQuery[] }> => {
    const start = captured.length;
    const result = await fn();
    return { result, queries: captured.slice(start) };
  };

  return { sqlite, db, trace };
}

test("主要クエリはマルチテナントの task/schedule_revision/system_log 全件スキャンや不要な一時ソートを行わない", async (t) => {
  const { sqlite, db, trace } = fixture(t);
  const now = new Date();

  // Seed both boards with dependencies, schedules, replies, attachments, intake, and logs.
  const preA = await writeTask(db, aiA, { title: "A 先行" });
  const depA = await writeTask(db, aiA, { title: "A 後続", dependencyIds: [preA.id] });
  const plainA = await writeTask(db, aiA, { title: "A 単体" });
  const intakeA = await saveRequest(db, ownerA, {
    title: "A 受付",
    description: "振り分け待ち",
    requestId: crypto.randomUUID(),
    intake: true,
  });
  const preB = await writeTask(db, aiB, { title: "B 先行" });
  await writeTask(db, aiB, { title: "B 後続", dependencyIds: [preB.id] });
  await saveSchedule(
    db,
    aiA,
    {
      title: "A 定期",
      brief: { goal: "目的", work: "作業", done: "報告" },
      time_zone: "Asia/Tokyo",
      rule: { frequency: "daily", hour: 9, minute: 0 },
      workflow: { overlap: "serial", depends_on: [], steps: [] },
    },
    now,
  );
  // Create a question + reply on A and complete preA to generate a dependency notice.
  await recordEvent(db, aiA, plainA.id, "claim", { assignedOnly: false });
  const askedA = await recordEvent(db, aiA, plainA.id, "questions", { version: 1, message: "確認事項です" });
  await recordEvent(db, ownerA, plainA.id, "replies", { version: 2, questionId: askedA.latestEventId, message: "承認しました" });
  await recordEvent(db, aiA, preA.id, "claim", { assignedOnly: false });
  // Seed a completion beyond the original one-second setup window. Notice
  // visibility must depend on the event timestamp, not on fixture speed.
  const completedAt = new Date(Date.now() + 2_000);
  await recordEvent(db, aiA, preA.id, "complete", { version: 1, message: "先行完了" }, undefined, completedAt);

  sqlite.prepare(`
    INSERT INTO task_attachment(id,board_id,task_id,shared,submitted_by,submitted_at,name,media,size,preview)
    VALUES ('att1','b1',?,1,'a1',?,'report.html','text/html',3,'YWJj')
  `).run(preA.id, now.getTime());
  sqlite.prepare(`
    INSERT INTO system_log(id,kind,code,actor_id,occurred_at)
    VALUES ('log1','api_error','500',NULL,?)
  `).run(now.getTime());

  // 1. detail(id) and listTasks (board-wide & claimable_only & assigned_only)
  const detailRun = await trace(() => detail(db, ownerA, depA.id));
  assert.deepEqual(detailRun.result.blockedBy, []);
  const detailBlockerPlan = detailRun.queries[0].plan.join("\n");
  assert.doesNotMatch(detailBlockerPlan, /\bSCAN (?:t|task)\b/, detailBlockerPlan);
  assert.doesNotMatch(detailBlockerPlan, /USE TEMP B-TREE FOR ORDER BY/, detailBlockerPlan);

  const listAllRun = await trace(() => listTasks(db, ownerA, new URLSearchParams()));
  const listAllPlan = listAllRun.queries[0].plan.join("\n");
  assert.doesNotMatch(listAllPlan, /\bSCAN (?:t|task)\b/, listAllPlan);
  assert.match(listAllPlan, /task_board_blockable_idx/, listAllPlan);
  assert.match(listAllPlan, /work_proposal_decided_idx/, listAllPlan);
  assert.doesNotMatch(listAllPlan, /work_proposal.*USE TEMP B-TREE/, listAllPlan);

  const listClaimableRun = await trace(() =>
    listTasks(db, aiA, new URLSearchParams("claimable_only=true")),
  );
  const listClaimablePlan = listClaimableRun.queries[0].plan.join("\n");
  assert.doesNotMatch(listClaimablePlan, /\bSCAN (?:t|task)\b/, listClaimablePlan);
  assert.match(listClaimablePlan, /task_board_blockable_idx/, listClaimablePlan);

  // 2. claimableTasks
  const claimableRun = await trace(() => claimableTasks(db, "a1", now));
  const claimablePlan = claimableRun.queries[0].plan.join("\n");
  assert.doesNotMatch(claimablePlan, /\bSCAN (?:t|task)\b/, claimablePlan);

  // 3. boardSnapshot (verifies boardReplies partial index + todoNotices blocker scope)
  const boardRun = await trace(() => boardSnapshot(db, ownerA));
  const allBoardPlans = boardRun.queries.map((q) => q.plan.join("\n")).join("\n---\n");
  assert.doesNotMatch(allBoardPlans, /\bSCAN (?:t|task)\b/, allBoardPlans);
  assert.match(allBoardPlans, /event_reply_task_idx/, allBoardPlans);

  // 4. listTodoNotices & markTodoNoticeRead
  const beforeCompletion = await listTodoNotices(db, ownerA, new Date(completedAt.getTime() - 1));
  assert.ok(!beforeCompletion.some(n => n.kind === "dependency" && n.taskId === depA.id));
  const noticesRun = await trace(() => listTodoNotices(db, ownerA, completedAt));
  assert.ok(noticesRun.result.some((n) => n.kind === "dependency" && n.taskId === depA.id));
  const noticesPlans = noticesRun.queries.map((q) => q.plan.join("\n")).join("\n---\n");
  assert.doesNotMatch(noticesPlans, /\bSCAN (?:t|task)\b/, noticesPlans);
  assert.match(noticesPlans, /todo_dependency_board_at_idx/, noticesPlans);

  const depNotice = noticesRun.result.find((n) => n.kind === "dependency" && n.taskId === depA.id)!;
  const markRun = await trace(() =>
    markTodoNoticeRead(
      db,
      ownerA,
      { kind: "dependency", taskId: depNotice.taskId, eventId: depNotice.eventId },
      completedAt,
    ),
  );
  const markPlans = markRun.queries.map((q) => q.plan.join("\n")).join("\n---\n");
  assert.doesNotMatch(markPlans, /\bSCAN (?:t|task)\b/, markPlans);

  // 5. assignTask(assignedToOwner: true) uses schedule_revision_board_idx (no SCAN sr)
  const ownTarget = await saveRequest(db, ownerA, {
    title: "自分担当対象",
    requestId: crypto.randomUUID(),
  });
  const assignRun = await trace(() =>
    assignTask(db, ownerA, ownTarget.id, { assignedToOwner: true, assignmentVersion: 0 }),
  );
  const assignPlans = assignRun.queries.map((q) => q.plan.join("\n")).join("\n---\n");
  assert.doesNotMatch(assignPlans, /\bSCAN sr\b/, assignPlans);
  assert.match(assignPlans, /schedule_revision_board_idx/, assignPlans);

  // 6. listIntake uses task_board_intake_idx with no temp B-tree sort
  const intakeRun = await trace(() => listIntake(db, aiA));
  assert.equal(intakeRun.result.requests.length, 1);
  assert.equal(intakeRun.result.requests[0].id, intakeA.id);
  const intakeQuery = intakeRun.queries.find((q) => /\bfrom\s+[`"]task[`"]/i.test(q.sql))!;
  const intakePlan = intakeQuery.plan.join("\n");
  assert.match(intakePlan, /task_board_intake_idx/, intakePlan);
  assert.doesNotMatch(intakePlan, /USE TEMP B-TREE/, intakePlan);

  // 7. agentInbox & getPendingActions use event_complete_task_idx and task_board_assigned_agent_idx
  const inboxRun = await trace(() => getPendingActions(db, aiA, { limit: 20, offset: 0 }, now));
  const inboxPlans = inboxRun.queries.map((q) => q.plan.join("\n")).join("\n---\n");
  assert.match(
    inboxRun.queries[0].plan.slice(0, 4).join("\n"),
    /SEARCH e USING COVERING INDEX event_complete_task_idx/,
    inboxPlans,
  );
  assert.match(inboxPlans, /task_board_assigned_agent_idx/, inboxPlans);
  assert.doesNotMatch(inboxPlans, /\bSCAN (?:t|task)\b/, inboxPlans);

  // 8. health() uses event_complete_task_idx and work_proposal_decided_idx
  const healthRun = await trace(() => health(db, now));
  const healthPlans = healthRun.queries.map((q) => q.plan.join("\n")).join("\n---\n");
  assert.match(healthPlans, /event_complete_task_idx/, healthPlans);
  assert.match(healthPlans, /work_proposal_decided_idx/, healthPlans);

  // 9. boardPlanOverview & listAttachments use attachment covering/artifacts indexes
  const planRun = await trace(() => boardPlanOverview(db, ownerA.boardId, now));
  const planPlans = planRun.queries.map((q) => q.plan.join("\n")).join("\n---\n");
  assert.match(planPlans, /task_attachment_board_size_idx/, planPlans);

  const artifactsRun = await trace(() => listAttachments(db, ownerA, preA.id, null, true));
  assert.equal(artifactsRun.result.attachments.length, 1);
  const artifactsPlans = artifactsRun.queries.map((q) => q.plan.join("\n")).join("\n---\n");
  assert.match(artifactsPlans, /task_attachment_artifacts_idx/, artifactsPlans);
  assert.doesNotMatch(artifactsPlans, /USE TEMP B-TREE/, artifactsPlans);

  // 10. admin logs page uses log_time_idx without full table scan or temp B-tree
  sqlite.prepare(`
    INSERT INTO system_log(id,kind,code,actor_id,occurred_at)
    VALUES ('log2','auth_error','401',NULL,?)
  `).run(now.getTime() + 1000);
  const logsRun = await trace(() => readPage(db, new URLSearchParams("section=logs")));
  const logsPlans = logsRun.queries.map((q) => q.plan.join("\n")).join("\n---\n");
  assert.match(logsPlans, /log_time_idx/, logsPlans);
  assert.doesNotMatch(logsPlans, /USE TEMP B-TREE/, logsPlans);
  assert.ok(Array.isArray(logsRun.result));
  assert.equal(logsRun.result.length, 2);
  assert.equal(logsRun.result[0].id, "log2");
  assert.equal(logsRun.result[0].total, 2);
  const filteredLogs = await readPage(db, new URLSearchParams("section=logs&filter=api_error"));
  assert.ok(Array.isArray(filteredLogs));
  assert.equal(filteredLogs.length, 1);
  assert.equal(filteredLogs[0].id, "log1");
  assert.equal(filteredLogs[0].total, 1);
  const searchedLogs = await readPage(db, new URLSearchParams("section=logs&q=401"));
  assert.ok(Array.isArray(searchedLogs));
  assert.equal(searchedLogs.length, 1);
  assert.equal(searchedLogs[0].id, "log2");
  assert.equal(searchedLogs[0].total, 1);
  const emptyLogsPage = await readPage(db, new URLSearchParams("section=logs&page=2"));
  assert.deepEqual(emptyLogsPage, []);
});

test("最適化後も blockedBy・claimableTasks・inbox・health・searchHistory の境界値と他ボード隔離を維持する", async (t) => {
  const { db } = fixture(t);
  const now = new Date();

  // Board A: AI-completed prerequisite unblocks dependent task; uncompleted prerequisite blocks it.
  const donePre = await writeTask(db, aiA, { title: "AI完了先行" });
  const aiPre = await writeTask(db, aiA, { title: "AI未完了先行" });
  const blockedBoth = await writeTask(db, aiA, { title: "両方待ち", dependencyIds: [donePre.id, aiPre.id] });
  const blockedDoneOnly = await writeTask(db, aiA, { title: "完了先行のみ", dependencyIds: [donePre.id] });
  const ownTask = await saveRequest(db, ownerA, { title: "自分完了タスク", requestId: crypto.randomUUID() });
  await assignTask(db, ownerA, ownTask.id, { assignedToOwner: true, assignmentVersion: 0 });

  // Board B: independent blocked task must never leak into Board A.
  const foreignPre = await writeTask(db, aiB, { title: "他ボード先行" });
  await writeTask(db, aiB, { title: "他ボード後続", dependencyIds: [foreignPre.id] });

  // Complete donePre (AI) and ownTask (owner).
  await recordEvent(db, aiA, donePre.id, "claim", { assignedOnly: false });
  await recordEvent(db, aiA, donePre.id, "complete", { version: 1, message: "先行完了" });
  await completeOwnTask(db, ownerA, ownTask.id, { assignmentVersion: 1, message: "完了メモ" });

  const allA = await listTasks(db, ownerA, new URLSearchParams());
  assert.deepEqual(allA.find((item) => item.id === blockedDoneOnly.id)?.blockedBy, []);
  assert.deepEqual(allA.find((item) => item.id === blockedBoth.id)?.blockedBy, [aiPre.id]);

  // Single-id listTasks matches board-wide listTasks identically.
  const [singleBlocked] = await listTasks(db, ownerA, new URLSearchParams(), blockedBoth.id);
  assert.deepEqual(singleBlocked.blockedBy, [aiPre.id]);
  const [singleUnblocked] = await listTasks(db, ownerA, new URLSearchParams(), blockedDoneOnly.id);
  assert.deepEqual(singleUnblocked.blockedBy, []);

  // claimable_only and claimableTasks agree and exclude blockedBoth/ownTask while including blockedDoneOnly and aiPre.
  const claimableList = await listTasks(db, aiA, new URLSearchParams("claimable_only=true"));
  const claimableDirect = await claimableTasks(db, "a1", new Date(now.getTime() + 60_000));
  const listIds = new Set(claimableList.map((item) => item.id));
  const directIds = new Set(claimableDirect.map((item) => item.taskId));
  assert.deepEqual(listIds, directIds);
  assert.equal(listIds.has(blockedDoneOnly.id), true);
  assert.equal(listIds.has(aiPre.id), true);
  assert.equal(listIds.has(blockedBoth.id), false);
  assert.equal(listIds.has(ownTask.id), false);
  assert.equal(listIds.has(foreignPre.id), false);

  // inbox excludes completed, cancelled, and owner-completed tasks, while keeping active/waiting/ready tasks.
  const completedTask = await writeTask(db, aiA, { title: "完了済み" });
  await assignTask(db, ownerA, completedTask.id, { agentId: "a1", assignmentVersion: 0 });
  await recordEvent(db, aiA, completedTask.id, "claim", {});
  await recordEvent(db, aiA, completedTask.id, "progress", { version: 1, message: "検索キーワード1" });
  await recordEvent(db, aiA, completedTask.id, "complete", { version: 2, message: "検索キーワード2" });

  const cancelledTask = await writeTask(db, aiA, { title: "中止済み" });
  await assignTask(db, ownerA, cancelledTask.id, { agentId: "a1", assignmentVersion: 0 });
  await controlTask(db, ownerA, cancelledTask.id, "cancel", { version: 0 });

  const replyTask = await writeTask(db, aiA, { title: "返信待ち再開" });
  await recordEvent(db, aiA, replyTask.id, "claim", { assignedOnly: false });
  const asked = await recordEvent(db, aiA, replyTask.id, "questions", { version: 1, message: "質問" });
  await recordEvent(db, ownerA, replyTask.id, "replies", { version: 2, questionId: asked.latestEventId, message: "返信" });

  // Foreign board matching keyword must not leak into searchHistory.
  await recordEvent(db, aiB, foreignPre.id, "claim", { assignedOnly: false });
  await recordEvent(db, aiB, foreignPre.id, "progress", { version: 1, message: "検索キーワード1" });

  const inbox = await agentInbox(db, aiA, new Date(now.getTime() + 2 * 3_600_000));
  assert.equal(inbox.pending_replies, 1);
  assert.equal(inbox.in_progress, undefined);
  assert.equal(inbox.assigned_ready, undefined);

  const systemHealth = await health(db, new Date(now.getTime() + 2 * 3_600_000));
  assert.equal(systemHealth.waiting, 1);

  // searchHistory deduplicates tasks with multiple matching events and isolates boards.
  const hits = await searchHistory(db, ownerA, { q: "検索キーワード" });
  assert.deepEqual(hits, [completedTask.id]);
});

test("バッチ化後のアクセス検証・詳細統合・スケジュール依存・受付振分・管理認証の境界条件を満たす", async (t) => {
  const { sqlite, db, trace } = fixture(t);
  const now = new Date();

  // 1. resolveSessionAccess & activeAgentAccess consent + restriction precedence
  const beforeConsent = await resolveSessionAccess(db, "u1");
  assert.deepEqual(beforeConsent, { accepted: false });
  const agentBeforeConsent = await activeAgentAccess(db, "a1");
  assert.equal(agentBeforeConsent.accepted, false);
  assert.equal(agentBeforeConsent.actor.boardId, "b1");

  sqlite.exec(`
    INSERT INTO legal_acceptance(user_id,kind,version,accepted_at)
    SELECT 'u1', kind, max(version), 1000 FROM legal_document GROUP BY kind;
  `);
  const afterConsent = await resolveSessionAccess(db, "u1");
  assert.deepEqual(afterConsent, { accepted: true, actor: { boardId: "b1", userId: "u1" } });
  const agentAfterConsent = await activeAgentAccess(db, "a1");
  assert.equal(agentAfterConsent.accepted, true);

  sqlite.prepare("INSERT INTO user_restriction(user_id,kind,since,reason) VALUES('u1','suspended',?,?)")
    .run(now.getTime(), "test");
  await assert.rejects(resolveSessionAccess(db, "u1"), { status: 403 });
  await assert.rejects(activeAgentAccess(db, "a1"), { status: 401 });
  sqlite.exec("DELETE FROM user_restriction WHERE user_id='u1'");

  // 2. ownerTaskDetail matches detail + duplicateGroup + followupDetail identically
  const rep = await writeTask(db, aiA, { title: "代表タスク" });
  const dup = await writeTask(db, aiA, { title: "重複タスク" });
  await saveDuplicate(db, ownerA, dup.id, { representativeId: rep.id, version: 0 });
  await recordEvent(db, aiA, dup.id, "claim", { assignedOnly: false });
  await proposeFollowup(db, aiA, dup.id, { title: "次タスク案", description: "詳細", reason: "継続" });

  const combined = await ownerTaskDetail(db, ownerA, dup.id);
  const separate = {
    ...(await detail(db, ownerA, dup.id)),
    duplicateGroup: await duplicateGroup(db, ownerA, dup.id),
    ...(await followupDetail(db, ownerA, dup.id, "in_progress")),
  };
  assert.deepEqual(combined, separate);
  assert.equal(combined.duplicateGroup.representative?.id, rep.id);
  assert.equal(combined.followupProposals.length, 1);

  // 3. taskLatestKind returns latestKind and isolates boards
  const latest = await taskLatestKind(db, aiA, dup.id);
  assert.equal(latest.latestKind, "claim");
  await assert.rejects(taskLatestKind(db, aiB, dup.id), { status: 404 });

  // 4. resolveHayateContexts targets only requested task IDs (never loads full board)
  const hayateRun = await trace(() =>
    resolveHayateContexts(db, ownerA, [{ kind: "task", taskId: rep.id }]),
  );
  assert.equal(hayateRun.result.length, 1);
  assert.equal(hayateRun.result[0]?.kind, "task");
  if (hayateRun.result[0]?.kind === "task") {
    assert.equal(hayateRun.result[0].title, "代表タスク");
  }
  const hayateTaskPlan = hayateRun.queries[0]!.plan.join("\n");
  assert.match(hayateTaskPlan, /SEARCH task USING INDEX task_board_id_uidx \(board_id=\? AND id=\?\)/, hayateTaskPlan);
  assert.doesNotMatch(hayateTaskPlan, /\bSCAN task\b/, hayateTaskPlan);

  // 5. saveSchedule depends_on batch check rejects partial invalid prerequisites and allows duplicate valid IDs
  await assert.rejects(
    saveSchedule(
      db,
      aiA,
      {
        title: "部分不正依存",
        brief: { goal: "確認", work: "巡回", done: "報告" },
        time_zone: "Asia/Tokyo",
        rule: { frequency: "daily", hour: 9, minute: 0 },
        workflow: { overlap: "serial", depends_on: [rep.id, "nonexistent-task"], steps: [] },
      },
      now,
    ),
    { status: 400 },
  );
  const validSched = await saveSchedule(
    db,
    aiA,
    {
      title: "有効依存",
      brief: { goal: "確認", work: "巡回", done: "報告" },
      time_zone: "Asia/Tokyo",
      rule: { frequency: "daily", hour: 10, minute: 0 },
      workflow: { overlap: "serial", depends_on: [rep.id], steps: [] },
    },
    now,
  );
  assert.equal(validSched.workflow?.depends_on.length, 1);

  // 6. routeIntake rejects partial missing target (valid task + nonexistent agent -> 404)
  const intakeTask = await saveRequest(db, ownerA, {
    title: "受付対象",
    description: "テスト",
    requestId: crypto.randomUUID(),
    intake: true,
  });
  await assert.rejects(
    routeIntake(db, aiA, intakeTask.id, {
      agentId: "missing-agent",
      reason: "存在しないエージェント",
      assignmentVersion: 0,
      requestVersion: intakeTask.requestUpdatedAt!.getTime(),
    }),
    { status: 404 },
  );

  // 7. listAttachments preserves 404-before-400 on missing task with bad cursor
  await assert.rejects(listAttachments(db, ownerA, "missing-task", "bad-cursor"), { status: 404 });
  await assert.rejects(listAttachments(db, ownerA, dup.id, "bad-cursor"), { status: 400 });

  // 8. admin identify returns staff in 1 query and returns undefined for non-operator
  assert.equal(await identify(db, "u1"), undefined);
  sqlite.prepare("INSERT INTO operator(user_id,role,granted_at) VALUES('u1','admin',?)").run(now.getTime());
  const idRun = await trace(() => identify(db, "u1"));
  assert.deepEqual(idRun.result, { id: "u1", name: "A", role: "admin" });
  assert.equal(idRun.queries.length, 1);
});

test("authenticateBearer と authenticateOAuth は単一 SELECT で認証・制限・同意・60秒スロットルを判定し、Hayate ツール定義を遅延生成する", async (t) => {
  const { createHash } = await import("node:crypto");
  const { authenticateBearer } = await import("../../src/server/tasks/identity.ts");
  const { authenticateOAuth } = await import("../../src/server/oauth/grants.ts");
  const { selectHayateTools } = await import("../../src/server/tasks/hayate-tools.ts");
  const { sqlite, db, trace } = fixture(t);

  const t0 = new Date("2026-01-10T00:00:00Z");
  const bearerToken = "taka_" + "A".repeat(43);
  const bearerHash = createHash("sha256").update(bearerToken).digest("hex");
  const oauthToken = "taka_mcp_" + "B".repeat(43);
  const oauthHash = createHash("sha256").update(oauthToken).digest("hex");
  const expiresAt = t0.getTime() + 3_600_000;

  sqlite.prepare(`
    INSERT INTO agent_credential(id,agent_id,token_hash,expires_at,created_at)
    VALUES ('cred1','a1',?,?,?)
  `).run(bearerHash, expiresAt, t0.getTime() - 1000);
  sqlite.prepare(`
    INSERT INTO mcp_grant(id,agent_id,client_hash,client_name,access_hash,access_until,refresh_hash,expires_at)
    VALUES ('grant1','a1','chash','client',?,?,'rhash',?)
  `).run(oauthHash, expiresAt, expiresAt);

  // 1. Before legal consent -> { accepted: false } in 1 SELECT, no lastUsedAt write.
  const bearerNoConsent = await trace(() => authenticateBearer(db, `Bearer ${bearerToken}`, t0));
  assert.deepEqual(bearerNoConsent.result, { accepted: false });
  assert.equal(bearerNoConsent.queries.length, 1);

  const oauthNoConsent = await trace(() => authenticateOAuth(db, oauthToken, t0));
  assert.deepEqual(oauthNoConsent.result, { accepted: false });
  assert.equal(oauthNoConsent.queries.length, 1);

  // 2. Grant legal consent -> 1 SELECT, returns touchLastUsed on first use.
  sqlite.exec(`
    INSERT INTO legal_acceptance(user_id,kind,version,accepted_at)
    SELECT 'u1', kind, max(version), 1000 FROM legal_document GROUP BY kind;
  `);
  const bearerFirst = await trace(() => authenticateBearer(db, `Bearer ${bearerToken}`, t0));
  assert.equal(bearerFirst.queries.length, 1);
  assert.equal(bearerFirst.result.accepted, true);
  if (bearerFirst.result.accepted) {
    assert.deepEqual(bearerFirst.result.actor, { boardId: "b1", agentId: "a1" });
    assert.equal(typeof bearerFirst.result.touchLastUsed, "function");
    await bearerFirst.result.touchLastUsed!();
  }

  // Within 59.999s -> throttled (no touchLastUsed).
  const bearerWithin = await authenticateBearer(db, `Bearer ${bearerToken}`, new Date(t0.getTime() + 59_999));
  assert.equal(bearerWithin.accepted, true);
  if (bearerWithin.accepted) assert.equal(bearerWithin.touchLastUsed, undefined);

  // At exact 60.000s -> returns touchLastUsed again.
  const bearerAt60 = await authenticateBearer(db, `Bearer ${bearerToken}`, new Date(t0.getTime() + 60_000));
  assert.equal(bearerAt60.accepted, true);
  if (bearerAt60.accepted) assert.equal(typeof bearerAt60.touchLastUsed, "function");

  // Same 1-SELECT + 60s throttle checks for authenticateOAuth.
  const oauthFirst = await trace(() => authenticateOAuth(db, oauthToken, t0));
  assert.equal(oauthFirst.queries.length, 1);
  assert.equal(oauthFirst.result.accepted, true);
  if (oauthFirst.result.accepted) {
    assert.deepEqual(oauthFirst.result.actor, { boardId: "b1", agentId: "a1" });
    assert.equal(typeof oauthFirst.result.touchLastUsed, "function");
    await oauthFirst.result.touchLastUsed!();
  }
  const oauthWithin = await authenticateOAuth(db, oauthToken, new Date(t0.getTime() + 59_999));
  assert.equal(oauthWithin.accepted, true);
  if (oauthWithin.accepted) assert.equal(oauthWithin.touchLastUsed, undefined);
  const oauthAt60 = await authenticateOAuth(db, oauthToken, new Date(t0.getTime() + 60_000));
  assert.equal(oauthAt60.accepted, true);
  if (oauthAt60.accepted) assert.equal(typeof oauthAt60.touchLastUsed, "function");

  // 3. Invalid token / expired / restricted owner / disabled agent -> 401.
  await assert.rejects(authenticateBearer(db, "Bearer invalid", t0), { status: 401 });
  await assert.rejects(authenticateOAuth(db, "taka_mcp_unknown", t0), { status: 401 });
  await assert.rejects(authenticateBearer(db, `Bearer ${bearerToken}`, new Date(expiresAt)), { status: 401 });
  await assert.rejects(authenticateOAuth(db, oauthToken, new Date(expiresAt)), { status: 401 });

  sqlite.prepare("INSERT INTO user_restriction(user_id,kind,since,reason) VALUES('u1','suspended',?,?)")
    .run(t0.getTime(), "test");
  await assert.rejects(authenticateBearer(db, `Bearer ${bearerToken}`, t0), { status: 401 });
  await assert.rejects(authenticateOAuth(db, oauthToken, t0), { status: 401 });
  sqlite.exec("DELETE FROM user_restriction WHERE user_id='u1'");

  sqlite.prepare("UPDATE agent SET disabled_at=? WHERE id='a1'").run(t0.getTime());
  await assert.rejects(authenticateBearer(db, `Bearer ${bearerToken}`, t0), { status: 401 });
  await assert.rejects(authenticateOAuth(db, oauthToken, t0), { status: 401 });

  // 4. selectHayateTools builds prefix lazily and returns frozen identical reference.
  const tools = selectHayateTools();
  assert.equal(tools.allows("search_tasks"), true);
  assert.equal(tools.allows("list_github_reviews"), false);
  const firstPrefix = tools.prefix;
  const secondPrefix = tools.prefix;
  assert.equal(firstPrefix, secondPrefix);
  assert.ok(firstPrefix.tools?.[0]?.functionDeclarations.some((d) => d.name === "search_tasks"));
});

