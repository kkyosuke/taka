import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { migrateDomain } from "../../scripts/domain.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import { taskErrorStatus } from "../../src/server/tasks/validation.ts";
import { manage } from "../../src/server/tasks/identity.ts";
import { changeWork } from "../../src/server/tasks/collaboration.ts";
import {
  generateDay,
  saveSchedule,
  manageSchedule,
  previewSchedule,
  listSchedules,
  listScheduleStepCandidates,
} from "../../src/server/schedules/service.ts";
import {
  DAY,
  HOUR,
  dayStart,
  jstDate,
  occurrences,
  nextRun,
  resolveStepStartAt,
  type Revision,
} from "../../src/server/schedules/clock.ts";
import { claimableTasks } from "../../src/server/db/queries.ts";
import { formatHealth, healthQueries } from "../../src/server/health.ts";
import { agentInbox, getPendingActions } from "../../src/server/tasks/inbox.ts";
import { saveProject } from "../../src/server/tasks/projects.ts";
import { acceptInviteToken, createInviteLink } from "../../src/server/tasks/sharing.ts";
import { listTodoNotices } from "../../src/server/tasks/todo-notices.ts";
import {
  assignTask,
  boardSnapshot,
  completeOwnTask,
  controlTask,
  listTasks,
  saveRequest,
  recordEvent,
  detail,
} from "../../src/server/tasks/service.ts";

const actor = { boardId: "b", agentId: "a" };
const day = "2025-02-03";
const start = dayStart(day);
const at = (hour: number) => new Date(start + hour * HOUR);
const input = {
  title: "定期レビュー",
  brief: { goal: "運用を確認", work: "前回からの変更を確認する", done: "結果を報告する" },
  time_zone: "Asia/Tokyo",
  rule: { frequency: "hourly", minute: 0 },
} as const;

function fixture(t: TestContext) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec(
    "CREATE TABLE session(userId TEXT); CREATE TABLE user(id TEXT PRIMARY KEY,email TEXT); INSERT INTO user VALUES('u','u@example.test'),('v','v@example.test')",
  );
  migrateDomain(sqlite);
  sqlite.exec(
    "INSERT INTO board VALUES ('b','u',0),('other','v',0); INSERT INTO board_plan(board_id,plan_id,tier,updated_at) VALUES ('b','pro','premium',0),('other','pro','premium',0); INSERT INTO agent(id,board_id,name,created_at) VALUES('a','b','AI',0),('c','b','AI',0),('d','other','AI',0)",
  );
  const db = localDatabase(sqlite);
  const tasks = () => listTasks(db, actor, new URLSearchParams());
  return { sqlite, db, tasks };
}

test("10:15 の登録、翌日24回の生成、対象日再処理と所有者制限", async (t) => {
  const { sqlite, db, tasks } = fixture(t);
  const parent = await saveSchedule(db, actor, input, at(10.25));
  assert.deepEqual(parent.nextRunAt, at(11));
  assert.equal((await tasks()).length, 13);
  const child = (await tasks())[0];
  await assert.rejects(
    saveRequest(
      db,
      { boardId: "b", userId: "u" },
      { title: "直接編集", requestVersion: 0 },
      child.id,
    ),
    { status: 403 },
  );
  assert.equal((await detail(db, actor, child.id)).title, input.title);
  assert.equal((await generateDay(db, day)).written, 0);
  assert.equal((await generateDay(db, "2025-02-04")).written, 24);
  assert.equal((await generateDay(db, "2025-02-04")).written, 0);
  assert.equal((await tasks()).length, 37);
  assert.ok((await tasks()).every((t) => t.scheduledAt! >= at(11)));
  sqlite.exec(
    "INSERT INTO user_restriction(user_id,kind,since) VALUES('u','suspended',1)",
  );
  assert.equal((await generateDay(db, "2025-02-05")).written, 0);
});

test("担当巡回は定期各回を登録者に絞り、手動の変更・解除を再生成で上書きしない", async (t) => {
  const { db, tasks } = fixture(t);
  const owner = { boardId: "b", userId: "u" };
  const worker = { boardId: "b", agentId: "c" };
  const poll = (who: typeof actor) => listTasks(db, who, new URLSearchParams("assigned_only=true"));
  const plan = await saveSchedule(db, actor, input, at(0.5));
  await generateDay(db, "2025-02-04");
  const mine = await poll(actor);
  assert.equal(mine.length, 47);
  assert.ok(mine.every((row) => row.assignedAgentId === "a" && row.isAssignedToMe && !row.isAssignee));
  assert.deepEqual(await poll(worker), []);
  assert.deepEqual(await poll({ boardId: "other", agentId: "d" }), []);
  await assert.rejects(listTasks(db, owner, new URLSearchParams("assigned_only=true")), { status: 403 });
  await assert.rejects(listTasks(db, actor, new URLSearchParams("assigned_only=1")), { status: 400 });
  const [move, clear] = mine.filter((row) => row.scheduledAt! >= at(4) && row.scheduledAt! < at(24));
  await assignTask(db, owner, move.id, { agentId: "c", assignmentVersion: 0 });
  await assignTask(db, owner, clear.id, { agentId: null, assignmentVersion: 0 });
  await saveSchedule(db, actor, { schedule_id: plan.id, version: plan.version, title: "新版" }, at(2));
  await generateDay(db, day);
  await generateDay(db, "2025-02-04");
  assert.equal((await tasks()).find((row) => row.id === clear.id)?.assignedAgentId, null);
  assert.deepEqual((await poll(worker)).map((row) => row.id), [move.id]);
  assert.equal((await poll(actor)).length, 45);
  assert.ok((await listTasks(db, actor, new URLSearchParams("claimable_only=true"))).some((row) => row.id === clear.id));
  for (const id of [move.id, clear.id]) {
    await assert.rejects(recordEvent(db, actor, id, "claim", { assignedOnly: true }), { status: 409 });
  }
  const started = await recordEvent(db, worker, move.id, "claim", { assignedOnly: true });
  assert.equal(started.isAssignee, true);
  assert.deepEqual(await poll(worker), []);
  assert.equal((await listTasks(db, worker, new URLSearchParams("mine_only=true&status=in_progress")))[0].id, move.id);
});

test("担当巡回に時刻前の実行回を含めず、停止した登録者には新たに割り当てない", async (t) => {
  const { sqlite, db, tasks } = fixture(t);
  const tomorrow = dayStart(jstDate(new Date())) + DAY;
  await saveSchedule(db, actor, input, new Date(tomorrow + HOUR / 2));
  const runs = await tasks();
  assert.equal(runs.length, 23);
  assert.ok(runs.every((row) => row.isAssignedToMe));
  assert.deepEqual(await listTasks(db, actor, new URLSearchParams("assigned_only=true")), []);
  await assert.rejects(recordEvent(db, actor, runs[0].id, "claim", { assignedOnly: true }),
    (error) => taskErrorStatus(error) === 409);
  sqlite.prepare("UPDATE agent SET disabled_at=? WHERE id='a'").run(tomorrow + HOUR);
  const next = jstDate(new Date(tomorrow + DAY));
  assert.equal((await generateDay(db, next)).written, 24);
  const fresh = (await tasks()).filter((row) => row.scheduledAt!.getTime() >= tomorrow + DAY);
  assert.equal(fresh.length, 24);
  assert.ok(fresh.every((row) => row.assignedAgentId === null));
});

test("担当巡回の引き受け直前に担当が解除されても開始しない", async (t) => {
  const { sqlite, db, tasks } = fixture(t);
  await saveSchedule(db, actor, input, at(0.5));
  const { id } = (await tasks())[0];
  // The owner clears the reservation after the service read but before INSERT.
  const racing = new Proxy(db, {
    get(target, key, receiver) {
      if (key === "insert") {
        sqlite.prepare("UPDATE task SET assigned_agent_id=NULL WHERE id=?").run(id);
      }
      return Reflect.get(target, key, receiver);
    },
  });
  await assert.rejects(recordEvent(racing, actor, id, "claim", { assignedOnly: true }),
    (error) => taskErrorStatus(error) === 409);
  assert.equal((await detail(db, actor, id)).status, "pending");
  assert.equal((await detail(db, actor, id)).assignedAgentId, null);
});

test("同じボードの有効な定期予定を並行登録しても1件だけ残す", async (t) => {
  const { db, sqlite } = fixture(t);
  const now = at(10.25);
  const second = { boardId: "b", agentId: "c" };
  const [first, again] = await Promise.all([
    saveSchedule(db, actor, { ...input, brief: { ...input.brief, work: "初回内容" } }, now),
    saveSchedule(db, second, { ...input, time_zone: "Japan", brief: { ...input.brief, work: "上書きしない" } }, now),
  ]);
  assert.equal(first.id, again.id);
  assert.equal("duplicate" in again && again.duplicate, true);
  assert.equal(again.createdBy, actor.agentId);
  assert.deepEqual(again.structuredBrief, { ...input.brief, work: "初回内容" });
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM schedule").get()?.n, 1);
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM schedule_revision").get()?.n, 1);
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM task").get()?.n, 13);

  sqlite.exec("INSERT INTO project(id,board_id,name,color,created_at) VALUES('tag','b','分離','#205bda',0)");
  const otherBoard = { boardId: "other", agentId: "d" };
  const distinct = await Promise.all([
    saveSchedule(db, actor, { ...input, project_id: "tag" }, now),
    saveSchedule(db, actor, { ...input, time_zone: "UTC" }, now),
    saveSchedule(db, actor, { ...input, rule: { frequency: "hourly", minute: 30 } }, now),
    saveSchedule(db, actor, { ...input, rule: { frequency: "weekly", hour: 12, minute: 0, iso_weekday: 1 } }, now),
    saveSchedule(db, actor, { ...input, rule: { frequency: "weekly", hour: 12, minute: 0, iso_weekday: 2 } }, now),
    saveSchedule(db, actor, { ...input, rule: { frequency: "weekly", hour: 13, minute: 0, iso_weekday: 1 } }, now),
    saveSchedule(db, otherBoard, input, now),
  ]);
  assert.equal(new Set([first.id, ...distinct.map((p) => p.id)]).size, 8);
  await saveSchedule(db, actor, { schedule_id: first.id, version: first.version, enabled: false }, at(10.5));
  const replacement = await saveSchedule(db, actor, input, at(11));
  assert.notEqual(replacement.id, first.id);
  const edited = await saveSchedule(db, actor, {
    schedule_id: replacement.id, version: replacement.version, brief: { ...input.brief, work: "意図した編集" },
  }, at(11.1));
  assert.equal(edited.id, replacement.id);
  assert.deepEqual(edited.structuredBrief, { ...input.brief, work: "意図した編集" });
});

test("停止期間を飛ばし、将来分のID・着手済みの内容・履歴を維持する", async (t) => {
  const { db, tasks } = fixture(t);
  const parent = await saveSchedule(db, actor, input, at(0));
  const find = async (h: number) =>
    (await tasks()).find((t) => t.scheduledAt?.getTime() === at(h).getTime());
  const ten = (await find(10))!,
    twelve = (await find(12))!;
  await recordEvent(db, actor, ten.id, "claim", {});
  const edit = {
    schedule_id: parent.id,
    version: parent.version,
    enabled: false,
  };
  const paused = await saveSchedule(db, actor, edit, at(10.5));
  assert.equal(paused.nextRunAt, null);
  assert.equal((await generateDay(db, "2025-02-04")).written, 0);
  assert.equal((await listSchedules(db, actor, false, at(11))).length, 1);
  assert.equal((await listSchedules(db, actor, true, at(11))).length, 0);
  assert.equal((await tasks()).length, 1);
  await assert.rejects(recordEvent(db, actor, twelve.id, "claim", {}), {
    status: 404,
  });
  await assert.rejects(saveSchedule(db, actor, edit, at(11)), { status: 409 });
  await saveSchedule(
    db,
    actor,
    { ...edit, version: paused.version, enabled: true, title: "変更後" },
    at(11.5),
  );
  await generateDay(db, day);
  assert.equal(await find(11), undefined);
  assert.equal((await find(12))?.id, twelve.id);
  assert.equal((await find(12))?.title, "変更後");
  assert.equal((await find(10))?.title, input.title);
  assert.equal((await detail(db, actor, ten.id)).events.length, 1);
  assert.equal((await tasks()).length, 23);
});

test("変更後は直前から1時間未満の回と消えた予定を除外し、版の競合を検出する", async (t) => {
  const { db, tasks } = fixture(t);
  const parent = await saveSchedule(db, actor, input, at(0));
  const edit = {
    schedule_id: parent.id,
    version: parent.version,
    rule: { frequency: "hourly", minute: 30 },
  } as const;
  const results = await Promise.allSettled([
    saveSchedule(db, actor, edit, at(10.1)),
    saveSchedule(db, actor, edit, at(10.2)),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(
    results.find((r) => r.status === "rejected")?.reason.status,
    409,
  );
  const [plan] = await listSchedules(db, actor, true, at(10.25));
  assert.deepEqual(plan.nextRunAt, at(11.5));
  const times = (await tasks()).map((t) => t.scheduledAt?.getTime());
  assert.ok(times.includes(at(10).getTime()));
  assert.ok(!times.includes(at(10.5).getTime()));
  assert.ok(!times.includes(at(11).getTime()));
  assert.ok(times.includes(at(11.5).getTime()));
});

test("登録者・ボード・タグ・タイムゾーンを検証し失敗時は親も残さない", async (t) => {
  const { sqlite, db } = fixture(t);
  await assert.rejects(
    saveSchedule(db, actor, { ...input, time_zone: "Invalid/Zone" }, at(1)),
    { status: 400 },
  );
  await assert.rejects(
    saveSchedule(db, actor, { ...input, project_id: "absent" }, at(1)),
    { status: 404 },
  );
  await assert.rejects(
    saveSchedule(db, { boardId: "b", userId: "u" }, input, at(1)),
    { status: 403 },
  );
  sqlite.exec(
    "CREATE TRIGGER stop_task BEFORE INSERT ON task BEGIN SELECT RAISE(ABORT, 'test failure'); END",
  );
  await assert.rejects(saveSchedule(db, actor, input, at(1)), /test failure/);
  assert.equal(
    sqlite.prepare("SELECT count(*) AS n FROM schedule").get()?.n,
    0,
  );
  sqlite.exec("DROP TRIGGER stop_task");
  const p = await saveSchedule(db, actor, input, at(1));
  const edit = { schedule_id: p.id, version: p.version, enabled: false };
  await assert.rejects(
    saveSchedule(db, { boardId: "b", agentId: "c" }, edit, at(2)),
    { status: 403 },
  );
  const other = { boardId: "other", agentId: "d" };
  assert.deepEqual(await listSchedules(db, other), []);
  await assert.rejects(saveSchedule(db, other, edit, at(2)), { status: 404 });
});

test("JST の日付境界・曜日・夏時間の欠落と重複", () => {
  assert.equal(jstDate(new Date(start)), day);
  assert.equal(jstDate(new Date(start - 1)), "2025-02-02");
  assert.throws(() => dayStart("2025-02-29"));
  const revision: Revision = {
    scheduleId: "s",
    boardId: "b",
    effectiveAt: new Date(0),
    changedBy: "a",
    assigneeKind: "agent",
    assigneeAgentId: null,
    assigneeUserId: null,
    enabled: true,
    projectId: null,
    title: "X",
    description: "",
    structuredBrief: null,
    workflow: null,
    ownerEdited: false,
    timeZone: "America/New_York",
    frequency: "daily",
    minute: 30,
    hour: 2,
    isoWeekday: null,
    monthDay: null,
    weekdayMask: null,
  };
  const runs = (date: string, r: Revision) =>
    occurrences([r], dayStart(date), dayStart(date) + DAY);
  assert.equal(runs("2025-03-09", revision).length, 0);
  const fold = { ...revision, hour: 1 };
  assert.deepEqual(
    runs("2025-11-02", fold).map((s) => s.at),
    [Date.parse("2025-11-02T05:30Z")],
  );
  const hourly = { ...fold, frequency: "hourly" as const, hour: null };
  assert.equal(
    runs("2025-11-02", hourly).filter(
      (s) =>
        s.at >= Date.parse("2025-11-02T05:30Z") &&
        s.at <= Date.parse("2025-11-02T06:30Z"),
    ).length,
    2,
  );
  const weekly = {
    ...revision,
    timeZone: "Asia/Tokyo",
    frequency: "weekly" as const,
    isoWeekday: 1,
  };
  assert.equal(runs(day, weekly).length, 1);
  assert.equal(runs("2025-02-04", weekly).length, 0);
  assert.deepEqual(nextRun([weekly], at(2.5)), at(7 * 24 + 2.5));
});

test("日次生成の失敗後に不足分だけを補い、タグのアーカイブ後も停止できる", async (t) => {
  const { sqlite, db, tasks } = fixture(t);
  sqlite.exec("INSERT INTO project(id,board_id,name,color,created_at,archived_at) VALUES('p','b','運用','#123456',0,NULL)");
  const p = await saveSchedule(
    db,
    actor,
    { ...input, project_id: "p" },
    at(23.5),
  );
  await saveSchedule(db, actor, { ...input, title: "別の予定" }, at(23.75));
  sqlite.exec(
    "CREATE TRIGGER stop_batch BEFORE INSERT ON task WHEN NEW.title='別の予定' BEGIN SELECT RAISE(ABORT, 'test failure'); END",
  );
  assert.deepEqual(await generateDay(db, "2025-02-04"), {
    date: "2025-02-04", written: 24, failed: 1, nextCursor: null,
  });
  const first = await tasks();
  assert.equal(first.length, 24);
  assert.ok(first.every((t) => t.projectId === "p"));
  sqlite.exec("DROP TRIGGER stop_batch; UPDATE project SET archived_at=1");
  assert.equal((await generateDay(db, "2025-02-04")).written, 24);
  assert.equal((await tasks()).length, 48);
  await assert.rejects(
    saveSchedule(db, actor, { ...input, project_id: "p" }, at(24)),
    { status: 404 },
  );
  const paused = await saveSchedule(
    db,
    actor,
    { schedule_id: p.id, version: p.version, enabled: false },
    at(25),
  );
  assert.equal(paused.enabled, false);
  assert.equal((await tasks()).length, 24);
});

test("旧本文の時刻変更と、構造化後の実行回引き継ぎ", async (t) => {
  const { sqlite, db, tasks } = fixture(t);
  const legacy = "元の自由文\n改行も保持";
  sqlite.prepare("INSERT INTO schedule(id,board_id,created_by,created_at) VALUES ('legacy','b','a',?)").run(at(0).getTime());
  sqlite.prepare(`INSERT INTO schedule_revision(schedule_id,effective_at,board_id,changed_by,enabled,title,description,time_zone,frequency,minute)
    VALUES ('legacy',?,'b','a',1,'旧予定',?,'Asia/Tokyo','hourly',0)`).run(at(0).getTime(), legacy);
  await generateDay(db, day, at(1));
  const clock = await saveSchedule(db, actor, {
    schedule_id: "legacy", version: at(0).getTime(), rule: { frequency: "hourly", minute: 30 },
  }, at(8));
  assert.equal(clock.description, legacy);
  assert.equal(clock.structuredBrief, null);
  const find = async (hour: number) =>
    (await tasks()).find((t) => t.scheduledAt?.getTime() === at(hour).getTime())!;
  const past = await find(7);
  const future = await find(12.5);
  assert.equal(future.description, legacy);
  const edit = { schedule_id: "legacy", version: clock.version };
  await assert.rejects(saveSchedule(db, actor, { ...edit, description: "自由文の更新" } as unknown as typeof edit, at(9)), { status: 400 });
  await assert.rejects(saveSchedule(db, actor, { ...edit, brief: { ...input.brief, work: "作".repeat(161) } }, at(9)), { status: 400 });
  const updated = await saveSchedule(db, actor, { ...edit, brief: input.brief }, at(10));
  assert.deepEqual(updated.structuredBrief, input.brief);
  assert.deepEqual((await listSchedules(db, actor))[0].structuredBrief, input.brief);
  const after = await find(12.5);
  assert.equal(after.id, future.id);
  assert.deepEqual((await detail(db, actor, after.id)).structuredBrief, input.brief);
  assert.equal((await detail(db, actor, past.id)).description, legacy);
  assert.equal((await detail(db, actor, past.id)).structuredBrief, null);
  await generateDay(db, "2025-02-04");
  assert.deepEqual((await detail(db, actor, (await find(24.5)).id)).structuredBrief, input.brief);
});

test("定期タスクの担当を引き継いで元の AI を削除すると、次の工程と翌日分に元の担当を付けない", async t => {
  const { db } = fixture(t);
  const owner = { boardId: "b", userId: "u" };
  const worker = { boardId: "b", agentId: "c" };
  const workflow = { overlap: "serial" as const, depends_on: [], steps: ["集計", "報告"] };
  const plan = await saveSchedule(db, actor, { ...input, workflow }, at(21.5));
  const tasks = () => listTasks(db, worker, new URLSearchParams());
  const [run, next] = (await tasks()).sort((x,y) => +x.scheduledAt! - +y.scheduledAt!);
  await assignTask(db, owner, next.id, { agentId: "c", assignmentVersion: 0 });
  await recordEvent(db, actor, run.id, "claim", {});
  const first = (await tasks()).find(row => row.parentId === run.id)!;
  assert.equal(first.assignedAgentId, "a");
  await changeWork(db, owner, run.id, { kind: "handoff", targetId: "c", version: 1, note: "交代" });
  await manage(db, owner, ["agents", "a"], "DELETE", {});
  assert.equal((await detail(db, owner, next.id)).assignedAgentId, "c");
  assert.equal((await detail(db, owner, first.id)).assignedAgentId, null);
  await recordEvent(db, worker, first.id, "claim", { assignedOnly: false });
  await recordEvent(db, worker, first.id, "complete", { version: 1, message: "集計済み" });
  const second = (await tasks()).find(row => row.parentId === run.id && row.id !== first.id)!;
  assert.equal(second.assignedAgentId, null);
  await recordEvent(db, worker, second.id, "claim", { assignedOnly: false });
  assert.equal((await generateDay(db, "2025-02-04")).written, 24);
  const tomorrow = (await tasks()).filter(row => row.scheduleId === plan.id && row.scheduledAt! >= at(24));
  assert.equal(tomorrow.length, 24);
  assert.ok(tomorrow.every(row => row.assignedAgentId === null));
});

test("定期フローは依存・前回を待ち、次の工程を完了時だけ作る", async t => {
  const {db,tasks} = fixture(t);
  const request = await saveRequest(db,{boardId:"b",userId:"u"},{title:"先行", requestId:crypto.randomUUID()});
  const workflow = {overlap:"serial" as const,depends_on:[request.id],steps:["集計","報告"]};
  await assert.rejects(saveSchedule(db,{boardId:"other",agentId:"d"},{...input,workflow},at(21.5)),{status:400});
  await saveSchedule(db,actor,{...input,workflow},at(21.5));
  const [a,b] = (await tasks()).filter(x=>x.scheduleId).sort((x,y)=>+x.scheduledAt! - +y.scheduledAt!);
  const claim = (id:string)=>recordEvent(db,actor,id,"claim",{assignedOnly:false});
  const finish = (id:string)=>recordEvent(db,actor,id,"complete",{version:1,message:"完了"});
  await assert.rejects(claim(a.id),{status:409});
  await claim(request.id);
  await finish(request.id);
  await assert.rejects(claim(b.id),{status:409});
  await claim(a.id);
  const children = async () => (await tasks()).filter(x=>x.parentId===a.id);
  assert.deepEqual((await children()).map(x=>x.title),["集計"]);
  const first = (await children())[0];
  await claim(first.id);
  const human = { boardId: "b", userId: "u" } as const;
  const snapshot = await boardSnapshot(db, human);
  assert.deepEqual(snapshot.tasks.find(t=>t.id===a.id)?.runWorkflow, workflow);
  assert.equal(snapshot.tasks.find(t=>t.id===first.id)?.flowStep, 0);
  const submit = async (version: number, message: string) =>
    recordEvent(db, actor, first.id, "questions", { version, message, reviewRequired: true });
  const resume = (version: number) =>
    recordEvent(db, actor, first.id, "resume", { version, message: "確認後に再開" });
  const complete = (version: number) =>
    recordEvent(db, actor, first.id, "complete", { version, message: "集計完了" });
  const firstReview = await submit(1, "集計の初稿");
  await recordEvent(db, human, first.id, "replies", {
    version: 2, questionId: firstReview.latestEventId, message: "受け取りました",
  });
  await resume(3);
  await assert.rejects(complete(4), { status: 409 });
  assert.deepEqual((await children()).map(x=>x.title), ["集計"]);
  const result = await submit(4, "確定した集計");
  await recordEvent(db, human, first.id, "replies", {
    version: 5, questionId: result.latestEventId, reviewDecision: "approve",
  });
  await resume(6);
  const completions = await Promise.allSettled([complete(7), complete(7)]);
  assert.equal(completions.filter(x=>x.status==="fulfilled").length, 1);
  assert.equal((await children()).filter(x=>x.title==="報告").length, 1);
  const second = (await children()).find(x=>x.title==="報告")!;
  await assert.rejects(finish(a.id));
  await claim(second.id);
  await finish(second.id);
  await finish(a.id);
  await claim(b.id);
  assert.equal((await children()).length,2);
});

test("Webからの予定管理は所有者のみ、他ボードのAIを指定できない",async t=>{
  const {db,sqlite}=fixture(t);
  const owner={boardId:"b",userId:"u"};
  await assert.rejects(manageSchedule(db,actor,{...input,agentId:"a"}),{status:403});
  await assert.rejects(manageSchedule(db,owner,{...input,agentId:"d"}),{status:404});
  const plan=await manageSchedule(db,owner,{...input,agentId:"a"});
  assert.equal(sqlite.prepare("SELECT owner_edited FROM schedule_revision").get()?.owner_edited,1);
  const patch={schedule_id:plan.id,version:plan.version,enabled:false};
  await assert.rejects(manageSchedule(db,{boardId:"other",userId:"v"},patch),{status:404});
  assert.equal((await manageSchedule(db,owner,patch)).enabled,false);
  await assert.rejects(manageSchedule(db,owner,patch),{status:409});
});

test("毎月31日は短い月を飛ばし、月末はうるう年・通常年・年またぎに対応する", async (t) => {
  const { db, tasks } = fixture(t);
  const january = new Date("2024-01-30T00:00:00+09:00");
  const base = { ...input, title: "月次確認" };
  const fixedRule = { frequency: "monthly", day_of_month: 31, hour: 7, minute: 0 } as const;
  const monthEndRule = { ...fixedRule, day_of_month: "last" } as const;
  const save = (rule: typeof fixedRule | typeof monthEndRule) =>
    saveSchedule(db, actor, { ...base, rule }, january);
  const fixed = await save(fixedRule);
  const end = await save(monthEndRule);
  assert.notEqual(fixed.id, end.id);
  assert.equal((await save(fixedRule)).id, fixed.id);
  assert.equal((await save(monthEndRule)).id, end.id);
  const afterJanuary = await listSchedules(db, actor, true, new Date("2024-02-01T00:00:00+09:00"));
  assert.deepEqual(afterJanuary.find(x => x.id === fixed.id)?.nextRunAt, new Date("2024-03-31T07:00:00+09:00"));
  assert.deepEqual(afterJanuary.find(x => x.id === end.id)?.nextRunAt, new Date("2024-02-29T07:00:00+09:00"));
  assert.equal((await generateDay(db, "2024-02-29")).written, 1);
  assert.equal((await generateDay(db, "2024-02-29")).written, 0);
  assert.ok((await tasks()).some(x => x.scheduleId === end.id));
  const afterDecember = await listSchedules(db, actor, true, new Date("2024-12-31T08:00:00+09:00"));
  assert.deepEqual(afterDecember.find(x => x.id === end.id)?.nextRunAt, new Date("2025-01-31T07:00:00+09:00"));
  assert.equal((await generateDay(db, "2025-02-28")).written, 1);
  const edited = await saveSchedule(db, actor, { schedule_id: end.id, version: end.version, title: "月末チェック" }, new Date("2025-03-01T00:00+09:00"));
  assert.equal(edited.rule.day_of_month, "last");
  assert.deepEqual(edited.nextRunAt, new Date("2025-03-31T07:00:00+09:00"));
});

test("定期予定の事前表示と保存は月末・31日・既存の版を同じ基準で扱う", async t => {
  const {db} = fixture(t);
  const owner = {boardId:"b",userId:"u"};
  const now = new Date("2024-01-31T10:00:00+09:00");
  const rule = {frequency:"monthly",day_of_month:31,hour:7,minute:0} as const;
  const draft = {rule,time_zone:"Asia/Tokyo"};
  const preview = await previewSchedule(db,owner,draft,now);
  assert.equal(preview.skippedMonth,2);
  assert.deepEqual(await listSchedules(db,owner),[]);
  const saved = await saveSchedule(db,actor,{...input,...draft},now);
  assert.deepEqual(preview.nextRunAt,saved.nextRunAt);
  const edit = {...draft,rule:{...rule,day_of_month:"last" as const},schedule_id:saved.id,version:saved.version};
  const later = new Date(+now+1000);
  const end = await previewSchedule(db,owner,edit,later);
  assert.deepEqual(end.nextRunAt,new Date("2024-02-29T07:00+09:00"));
  assert.deepEqual((await previewSchedule(db,owner,edit,new Date("2025-02-01"))).nextRunAt,new Date("2025-02-28T07:00+09:00"));
  assert.equal(end.skippedMonth,null);
  await assert.rejects(previewSchedule(db,actor,draft,later),{status:403});
  await assert.rejects(previewSchedule(db,{boardId:"other",userId:"v"},edit,later),{status:404});
  await assert.rejects(previewSchedule(db,owner,{...edit,version:0},later),{status:409});
  await assert.rejects(previewSchedule(db,owner,{...draft,rule:{...rule,day_of_month:32}},later),{status:400});
  const result = await saveSchedule(db,actor,edit,later);
  assert.deepEqual(result.nextRunAt,end.nextRunAt);
  const due = new Date("2024-02-29T07:01:00+09:00");
  const adjust = {...edit,version:result.version,rule:{...rule,day_of_month:"last" as const,minute:15}};
  const next = await previewSchedule(db,owner,adjust,due);
  assert.deepEqual(next.nextRunAt,new Date("2024-03-31T07:15+09:00"));
  assert.deepEqual((await saveSchedule(db,actor,adjust,due)).nextRunAt,next.nextRunAt);
});

test("自分担当の定期予定はAI0件でも作成・編集でき、手動割当・完了済みを維持しAIの編集と工程を拒否する", async (t) => {
  const { db, sqlite } = fixture(t);
  // Create a clean board with zero active AI agents.
  sqlite.exec(`
    INSERT INTO user VALUES ('solo','solo@example.test');
    INSERT INTO board VALUES ('solo-board','solo',0);
    INSERT INTO board_plan(board_id,plan_id,tier,updated_at) VALUES ('solo-board','pro','premium',0);
  `);
  const solo = { boardId: "solo-board", userId: "solo" };
  const owner = { boardId: "b", userId: "u" };
  const otherOwner = { boardId: "other", userId: "v" };
  const now = new Date(start + 10 * HOUR + 15 * 60_000);

  // 0-AI-agent user can create an owner-assigned schedule and see clean sentinel-free output.
  const soloPlan = await manageSchedule(db, solo, {
    title: "自分の毎時チェック",
    brief: { goal: "確認", work: "手作業で確認", done: "メモを残す" },
    time_zone: "Asia/Tokyo",
    rule: { frequency: "hourly", minute: 0 },
    assignee: "owner",
  }, now);
  assert.equal(soloPlan.assignedToOwner, true);
  assert.equal(soloPlan.assigneeAgentId, null);
  assert.equal(soloPlan.createdBy, null);
  const soloBoard = await boardSnapshot(db, solo);
  assert.equal(soloBoard.agents.length, 0);
  assert.equal(soloBoard.schedules.length, 1);
  assert.equal(soloBoard.schedules[0].assignedToOwner, true);
  assert.ok(soloBoard.tasks.length >= 13);
  assert.ok(soloBoard.tasks.every((x) => x.assignedToOwner && x.assignedAgentId === null && x.assignedAgentName === null));

  // Reject workflow.steps on owner-assigned schedule and invalid assignee combinations.
  await assert.rejects(manageSchedule(db, owner, {
    ...input,
    assignee: "owner",
    workflow: { overlap: "parallel", steps: ["子工程"], depends_on: [] },
  }, now), { status: 400, message: /子タスク/ });
  await assert.rejects(manageSchedule(db, owner, {
    ...input,
    assignee: "owner",
    agentId: "a",
  }, now), { status: 400 });

  // Owner task cannot be referenced in workflow.depends_on.
  const ownOneOff = await saveRequest(db, owner, {
    requestId: crypto.randomUUID(),
    title: "自分の単発タスク",
    assignedToOwner: true,
  });
  await assert.rejects(manageSchedule(db, owner, {
    ...input,
    agentId: "a",
    workflow: { overlap: "parallel", steps: [], depends_on: [ownOneOff.id] },
  }, now), { status: 400 });

  // Owner schedule with serial overlap: completing first occurrence unblocks the next one.
  const serialPlan = await manageSchedule(db, owner, {
    title: "順番にやる自分のタスク",
    brief: { goal: "順次", work: "順番に確認", done: "完了" },
    time_zone: "Asia/Tokyo",
    rule: { frequency: "hourly", minute: 0 },
    assignee: "owner",
    workflow: { overlap: "serial", steps: [], depends_on: [] },
  }, now);
  const serialRuns = (await listTasks(db, owner, new URLSearchParams()))
    .filter((x) => x.scheduleId === serialPlan.id)
    .sort((x, y) => x.scheduledAt!.getTime() - y.scheduledAt!.getTime());
  assert.equal(serialRuns[0].blockedBy.length, 0);
  assert.deepEqual(serialRuns[1].blockedBy, [serialRuns[0].id]);
  // AI cannot claim owner-assigned occurrence or edit owner-assigned schedule.
  await assert.rejects(recordEvent(db, actor, serialRuns[0].id, "claim", {}), { status: 409 });
  await assert.rejects(saveSchedule(db, actor, {
    schedule_id: serialPlan.id,
    version: serialPlan.version,
    title: "AIからの改ざん",
  }, new Date(now.getTime() + 1000)), { status: 403 });
  await assert.rejects(manageSchedule(db, otherOwner, {
    schedule_id: serialPlan.id,
    version: serialPlan.version,
    enabled: false,
  }, new Date(now.getTime() + 1000)), { status: 404 });

  // Completing run[0] via completeOwnTask unblocks run[1] and preserves run[0] on schedule edits/pause.
  const completedRun = await completeOwnTask(db, owner, serialRuns[0].id, {
    assignmentVersion: serialRuns[0].assignmentVersion,
    message: "11時分を確認完了",
  }, new Date(serialRuns[0].scheduledAt!.getTime() + 5 * 60_000));
  assert.equal(completedRun.status, "completed");
  assert.equal(completedRun.ownerCompletionNote, "11時分を確認完了");
  assert.deepEqual((await detail(db, owner, serialRuns[1].id)).blockedBy, []);

  // Renaming the owner schedule updates pending run[1] without overwriting completed run[0].
  const renamed = await manageSchedule(db, owner, {
    schedule_id: serialPlan.id,
    version: serialPlan.version,
    title: "順番にやる自分のタスク（更新）",
  }, new Date(now.getTime() + 1500));
  assert.equal((await detail(db, owner, serialRuns[0].id)).title, "順番にやる自分のタスク");
  assert.equal((await detail(db, owner, serialRuns[1].id)).title, "順番にやる自分のタスク（更新）");

  // Manually override run[2] to agent 'c', then switch schedule from owner -> agent 'a':
  // - run[0] (owner-completed) stays owner + completed
  // - run[1] (untouched assignmentVersion=0) follows edit to agent 'a'
  // - run[2] (manual override assignmentVersion=1) keeps agent 'c'
  await assignTask(db, owner, serialRuns[2].id, {
    assignedToOwner: false,
    agentId: "c",
    assignmentVersion: serialRuns[2].assignmentVersion,
  });
  const toAi = await manageSchedule(db, owner, {
    schedule_id: serialPlan.id,
    version: renamed.version,
    agentId: "a",
  }, new Date(now.getTime() + 2000));
  assert.equal(toAi.assignedToOwner, false);
  assert.equal(toAi.assigneeAgentId, "a");
  const r0After = await detail(db, owner, serialRuns[0].id);
  const r1After = await detail(db, owner, serialRuns[1].id);
  const r2After = await detail(db, owner, serialRuns[2].id);
  assert.equal(r0After.assignedToOwner, true);
  assert.equal(r0After.status, "completed");
  assert.equal(r1After.assignedToOwner, false);
  assert.equal(r1After.assignedAgentId, "a");
  assert.equal(r2After.assignedToOwner, false);
  assert.equal(r2After.assignedAgentId, "c");

  // Switch back to owner -> run[1] becomes owner, run[2] keeps manual override 'c'.
  const backToOwner = await manageSchedule(db, owner, {
    schedule_id: serialPlan.id,
    version: toAi.version,
    assignee: "owner",
  }, new Date(now.getTime() + 3000));
  assert.equal(backToOwner.assignedToOwner, true);
  assert.equal((await detail(db, owner, serialRuns[1].id)).assignedToOwner, true);
  assert.equal((await detail(db, owner, serialRuns[2].id)).assignedAgentId, "c");

  // Pausing preserves owner-completed run in task list while hiding uncompleted future runs.
  await manageSchedule(db, owner, {
    schedule_id: serialPlan.id,
    version: backToOwner.version,
    enabled: false,
  }, new Date(now.getTime() + 4000));
  const afterPause = await listTasks(db, owner, new URLSearchParams());
  assert.ok(afterPause.some((x) => x.id === serialRuns[0].id && x.status === "completed"));
  assert.ok(!afterPause.some((x) => x.id === serialRuns[1].id));

  // AI-created schedule switched to owner by the board owner can no longer be edited by that AI.
  const aiCreated = await saveSchedule(db, actor, { ...input, title: "AI作成予定の引き取り" }, new Date(now.getTime() + 5000));
  const takenByOwner = await manageSchedule(db, owner, {
    schedule_id: aiCreated.id,
    version: aiCreated.version,
    assignee: "owner",
  }, new Date(now.getTime() + 6000));
  await assert.rejects(saveSchedule(db, actor, {
    schedule_id: aiCreated.id,
    version: takenByOwner.version,
    title: "元作成AIによる改ざん",
  }, new Date(now.getTime() + 7000)), { status: 403 });

  // DB CHECK constraint rejects invalid assignee_kind on schedule_revision.
  assert.throws(() => sqlite.prepare(
    `INSERT INTO schedule_revision(schedule_id,effective_at,board_id,changed_by,enabled,title,description,time_zone,frequency,minute,assignee_kind)
     VALUES (?, ?, 'b', 'a', 1, 'bad', '', 'Asia/Tokyo', 'hourly', 0, 'invalid')`,
  ).run(serialPlan.id, now.getTime() + 8000));

  // Combined: owner-assigned + weekdays (Mon-Fri) schedule creates owner tasks on workdays only.
  const ownerWorkdays = await manageSchedule(db, owner, {
    title: "平日の自分チェック",
    brief: { goal: "平日確認", work: "稼働日に確認", done: "メモ記入" },
    time_zone: "Asia/Tokyo",
    rule: { frequency: "weekdays", hour: 9, minute: 0, iso_weekdays: [1, 2, 3, 4, 5] },
    assignee: "owner",
  }, new Date("2025-02-03T08:00:00+09:00"));
  assert.equal(ownerWorkdays.assignedToOwner, true);
  assert.equal(ownerWorkdays.rule.frequency, "weekdays");
  assert.deepEqual(ownerWorkdays.rule.iso_weekdays, [1, 2, 3, 4, 5]);
});

test("平日と複数曜日指定の生成・次回計算・正規化重複排除・事前表示・DB制約を検証する", async (t) => {
  const { db, sqlite, tasks } = fixture(t);
  const owner = { boardId: "b", userId: "u" };
  // 2025-02-03 is Monday in JST.
  const monMorning = new Date("2025-02-03T08:00:00+09:00");
  const base = { ...input, title: "平日チェック" };

  // Default weekdays (omitted iso_weekdays) = Mon..Fri [1,2,3,4,5]
  const workdays = await saveSchedule(db, actor, {
    ...base,
    rule: { frequency: "weekdays", hour: 9, minute: 0 },
  }, monMorning);
  assert.equal(workdays.rule.frequency, "weekdays");
  assert.deepEqual(workdays.rule.iso_weekdays, [1, 2, 3, 4, 5]);
  assert.deepEqual(workdays.nextRunAt, new Date("2025-02-03T09:00:00+09:00"));

  // Duplicate detection regardless of day order or explicit Mon-Fri list
  const dup = await saveSchedule(db, actor, {
    ...base,
    rule: { frequency: "weekdays", hour: 9, minute: 0, iso_weekdays: [5, 3, 1, 4, 2] },
  }, monMorning);
  assert.equal(dup.id, workdays.id);
  assert.equal("duplicate" in dup && dup.duplicate, true);

  // Distinct weekday mask (Mon/Wed/Fri) creates a separate schedule
  let mwf!: Awaited<ReturnType<typeof saveSchedule>>;
  await assert.doesNotReject(async () => {
    mwf = await saveSchedule(db, actor, {
      ...base,
      rule: { frequency: "weekdays", hour: 9, minute: 0, iso_weekdays: [5, 1, 3] },
    }, monMorning);
  });
  assert.notEqual(mwf.id, workdays.id);
  assert.equal(mwf.rule.frequency, "weekdays");
  assert.deepEqual(mwf.rule.iso_weekdays, [1, 3, 5]);

  // Weekend-only [6, 7] nextRun lookahead from Monday (> 3 days away!)
  const weekendRule = { frequency: "weekdays" as const, hour: 10, minute: 30, iso_weekdays: [6, 7] };
  const weekendPreview = await previewSchedule(db, owner, { rule: weekendRule, time_zone: "Asia/Tokyo" }, monMorning);
  assert.deepEqual(weekendPreview.nextRunAt, new Date("2025-02-08T10:30:00+09:00"));
  assert.equal(weekendPreview.skippedMonth, null);
  const weekend = await saveSchedule(db, actor, { ...base, title: "週末巡回", rule: weekendRule }, monMorning);
  assert.deepEqual(weekend.nextRunAt, weekendPreview.nextRunAt);

  // Generate Tue..Sun and verify exact run days
  for (const d of ["2025-02-04", "2025-02-05", "2025-02-06", "2025-02-07", "2025-02-08", "2025-02-09"]) {
    await generateDay(db, d);
  }
  const all = await tasks();
  const daysFor = (scheduleId: string) =>
    all
      .filter((x) => x.scheduleId === scheduleId)
      .map((x) => jstDate(x.scheduledAt!))
      .sort();
  assert.deepEqual(daysFor(workdays.id), ["2025-02-03", "2025-02-04", "2025-02-05", "2025-02-06", "2025-02-07"]);
  assert.deepEqual(daysFor(mwf.id), ["2025-02-03", "2025-02-05", "2025-02-07"]);
  assert.deepEqual(daysFor(weekend.id), ["2025-02-08", "2025-02-09"]);

  // Friday after 09:00 JST -> next workday is Monday 09:00 JST
  const friAfternoon = new Date("2025-02-07T15:00:00+09:00");
  const listed = await listSchedules(db, actor, true, friAfternoon);
  assert.deepEqual(listed.find((x) => x.id === workdays.id)?.nextRunAt, new Date("2025-02-10T09:00:00+09:00"));

  // Editing title without rule preserves weekdayMask
  const renamed = await saveSchedule(db, actor, {
    schedule_id: mwf.id, version: mwf.version, title: "月水金チェック",
  }, new Date("2025-02-03T10:00:00+09:00"));
  assert.equal(renamed.rule.frequency, "weekdays");
  assert.deepEqual(renamed.rule.iso_weekdays, [1, 3, 5]);

  // Canonicalization: 1 day -> weekly, 7 days -> daily, and dedup matches direct weekly/daily
  let singleViaWeekdays!: Awaited<ReturnType<typeof saveSchedule>>;
  await assert.doesNotReject(async () => {
    singleViaWeekdays = await saveSchedule(db, actor, {
      ...base, title: "正規化単一", rule: { frequency: "weekdays", hour: 8, minute: 0, iso_weekdays: [3] },
    }, monMorning);
  });
  assert.equal(singleViaWeekdays.rule.frequency, "weekly");
  assert.equal(singleViaWeekdays.rule.iso_weekday, 3);
  const directWeekly = await saveSchedule(db, actor, {
    ...base, title: "正規化単一", rule: { frequency: "weekly", hour: 8, minute: 0, iso_weekday: 3 },
  }, monMorning);
  assert.equal(directWeekly.id, singleViaWeekdays.id);
  assert.equal("duplicate" in directWeekly && directWeekly.duplicate, true);

  let allSevenViaWeekdays!: Awaited<ReturnType<typeof saveSchedule>>;
  await assert.doesNotReject(async () => {
    allSevenViaWeekdays = await saveSchedule(db, actor, {
      ...base, title: "正規化毎日", rule: { frequency: "weekdays", hour: 8, minute: 0, iso_weekdays: [1, 2, 3, 4, 5, 6, 7] },
    }, monMorning);
  });
  assert.equal(allSevenViaWeekdays.rule.frequency, "daily");
  assert.equal(allSevenViaWeekdays.rule.iso_weekdays, undefined);
  const directDaily = await saveSchedule(db, actor, {
    ...base, title: "正規化毎日", rule: { frequency: "daily", hour: 8, minute: 0 },
  }, monMorning);
  assert.equal(directDaily.id, allSevenViaWeekdays.id);
  assert.equal("duplicate" in directDaily && directDaily.duplicate, true);

  // Switching from weekdays to monthly clears weekday_mask cleanly and vice versa
  const toMonthly = await saveSchedule(db, actor, {
    schedule_id: workdays.id, version: workdays.version,
    rule: { frequency: "monthly", hour: 9, minute: 0, day_of_month: "last" },
  }, new Date("2025-02-03T11:00:00+09:00"));
  assert.equal(toMonthly.rule.frequency, "monthly");
  assert.equal(toMonthly.rule.day_of_month, "last");
  assert.equal(toMonthly.rule.iso_weekdays, undefined);

  const backToWeekdays = await saveSchedule(db, actor, {
    schedule_id: workdays.id, version: toMonthly.version,
    rule: { frequency: "weekdays", hour: 9, minute: 0, iso_weekdays: [2, 4] },
  }, new Date("2025-02-03T12:00:00+09:00"));
  assert.equal(backToWeekdays.rule.frequency, "weekdays");
  assert.deepEqual(backToWeekdays.rule.iso_weekdays, [2, 4]);
  assert.equal(backToWeekdays.rule.day_of_month, undefined);

  // Preview rejects invalid weekday arrays
  await assert.rejects(previewSchedule(db, owner, {
    rule: { frequency: "weekdays", hour: 9, minute: 0, iso_weekdays: [] }, time_zone: "Asia/Tokyo",
  }, monMorning), { status: 400 });
  await assert.rejects(previewSchedule(db, owner, {
    rule: { frequency: "weekdays", hour: 9, minute: 0, iso_weekdays: [1, 1] }, time_zone: "Asia/Tokyo",
  }, monMorning), { status: 400 });

  // DST spring-forward skips non-existent local wall time on Sunday 2025-03-09 in America/New_York
  const dstRule = { frequency: "weekdays", hour: 2, minute: 30, iso_weekdays: [6, 7] } as const;
  const dstPreview = await previewSchedule(db, owner, {
    rule: dstRule, time_zone: "America/New_York",
  }, new Date("2025-03-08T12:00:00-05:00"));
  // Sun 2025-03-09 02:30 does not exist -> next run is Sat 2025-03-15 02:30 EDT (-04:00)
  assert.deepEqual(dstPreview.nextRunAt, new Date("2025-03-15T02:30:00-04:00"));

  // DB CHECK constraint revision_weekday_mask rejects invalid masks and cadence combinations
  const badInsert = sqlite.prepare(
    `INSERT INTO schedule_revision(schedule_id,effective_at,board_id,changed_by,enabled,title,description,time_zone,frequency,minute,hour,iso_weekday,month_day,weekday_mask)
     VALUES (?,?,?,?,1,'制約テスト','','Asia/Tokyo',?,?,?,?,?,?)`,
  );
  let ts = Date.parse("2026-01-01T00:00:00Z");
  for (const [freq, hour, isoDay, monthDay, mask] of [
    ["daily", 9, null, null, 0],     // empty mask
    ["daily", 9, null, null, 1],     // single bit (should be weekly)
    ["daily", 9, null, null, 64],    // single bit Sun
    ["daily", 9, null, null, 127],   // all 7 bits (should be daily)
    ["daily", 9, null, null, 128],   // out of range
    ["daily", 9, null, 15, 31],      // mutually exclusive with month_day
    ["weekly", 9, 1, null, 31],      // invalid with weekly
    ["hourly", null, null, null, 31],// invalid with hourly
  ] as const) {
    assert.throws(() => badInsert.run(workdays.id, ++ts, "b", "a", freq, 0, hour, isoDay, monthDay, mask));
  }
});

test("工程ごとの担当を改訂に固定し、未指定の工程だけ親の初回担当に戻す", async t => {
  const { db, tasks } = fixture(t);
  const owner = { boardId: "b", userId: "u" };
  const reviewer = { boardId: "b", agentId: "c" };
  const workflow = { overlap: "parallel" as const, depends_on: [], steps: ["確認", "集計", "再確認"], step_agent_ids: ["c", null, "c"] };
  const create = (ids: (string | null)[]) => manageSchedule(db, owner,
    { ...input, agentId: "a", workflow: { ...workflow, step_agent_ids: ids } }, at(21.5));
  for (const ids of [["c"], ["d",null,null], ["missing",null,null]])
    await assert.rejects(create(ids), {status:400});
  await assert.rejects(saveSchedule(db, actor, {...input, workflow}, at(21.5)), {status:403});
  const plan = await create(workflow.step_agent_ids);
  const [run] = (await tasks()).sort((x,y) => +x.scheduledAt! - +y.scheduledAt!);
  await recordEvent(db, actor, run.id, "claim", {});
  const step = async (title:string) => (await tasks()).find(x=>x.parentId===run.id && x.title===title)!;
  const first = await step("確認");
  assert.equal(first.assignedAgentId, "c");
  await recordEvent(db, reviewer, first.id, "claim", {});
  await recordEvent(db, reviewer, first.id, "complete", {version:1,message:"確認済み"});
  const second = await step("集計");
  assert.equal(second.assignedAgentId, "a");
  await manageSchedule(db, owner, {schedule_id:plan.id,version:plan.version,
    workflow:{...workflow,step_agent_ids:["a","a","a"]}},at(22.5));
  await recordEvent(db, actor, second.id, "claim", {});
  await recordEvent(db, actor, second.id, "complete", {version:1,message:"集計済み"});
  assert.equal((await step("再確認")).assignedAgentId, "c");
});

test("指定AIが削除された場合は新しい工程を未割当にする", async t => {
  const { db, tasks } = fixture(t);
  const owner = { boardId:"b", userId:"u" };
  const create = () => manageSchedule(db,owner,{...input,agentId:"a",
    workflow:{overlap:"parallel",depends_on:[],steps:["検算"],step_agent_ids:["c"]}},at(21.5));
  await create();
  await manage(db, owner, ["agents","c"], "DELETE", {});
  await assert.rejects(create(), {status:400});
  const [run] = await tasks();
  await recordEvent(db, actor, run.id, "claim", {});
  assert.equal((await tasks()).find(x=>x.parentId===run.id)!.assignedAgentId,null);
});

test("ボード所有者が許可した担当AIだけが定期予定の子タスクを他のAIに割り当てられる", async t => {
  const { db, sqlite, tasks } = fixture(t);
  const owner = { boardId: "b", userId: "u" };
  const reviewer = { boardId: "b", agentId: "c" };
  const path = ["agents", "a"];
  const permission = { assignScheduleSteps: true };
  const workflow = { overlap: "parallel" as const, steps: ["検算", "報告"], depends_on: [] };
  const delegated = { ...workflow, step_agent_ids: ["c", null] };
  const plan = await saveSchedule(db, actor, { ...input, workflow }, at(21));
  const change = { schedule_id: plan.id, version: plan.version, workflow: delegated };
  const snapshot = async () => (await boardSnapshot(db, owner)).agents.find(a => a.id === "a")!;
  assert.equal((await snapshot()).assignScheduleSteps, false);
  await assert.rejects(manage(db, actor, path, "PATCH", permission), { status: 403 });
  await assert.rejects(manage(db, { boardId: "other", userId: "v" }, path, "PATCH", permission), { status: 404 });
  await assert.rejects(manage(db, owner, path, "PATCH", { assignScheduleSteps: 1 }), { status: 400 });
  await manage(db, owner, path, "PATCH", { routeIntake: true, manageProjects: true, manageInstructions: true });
  await assert.rejects(saveSchedule(db, actor, change, at(21.1)), { status: 403 });
  assert.deepEqual(await manage(db, owner, path, "PATCH", permission), permission);
  assert.equal((await snapshot()).assignScheduleSteps, true);
  assert.equal(await listScheduleStepCandidates(db, reviewer), undefined);
  assert.deepEqual(await listScheduleStepCandidates(db, actor), [{ id: "c", name: "AI" }]);
  await assert.rejects(saveSchedule(db, reviewer, change, at(21.2)), { status: 403 });
  await assert.rejects(saveSchedule(db, actor, { ...change, workflow: { ...workflow, step_agent_ids: ["d", null] } }, at(21.2)), { status: 400 });
  const updated = await saveSchedule(db, actor, change, at(21.3));
  assert.deepEqual(updated.workflow, delegated);
  assert.equal(updated.assigneeAgentId, "a");
  await assert.rejects(saveSchedule(db, actor, change, at(21.4)), { status: 409 });
  const revert = { ...change, workflow, version: updated.version };
  const cleared = await saveSchedule(db, actor, revert, at(21.5));
  assert.deepEqual(cleared.workflow, workflow);
  const restored = await saveSchedule(db, actor, { ...change, version: cleared.version }, at(21.6));
  await manage(db, owner, path, "PATCH", { assignScheduleSteps: false });
  assert.equal((await snapshot()).assignScheduleSteps, false);
  assert.equal(await listScheduleStepCandidates(db, actor), undefined);
  await assert.rejects(saveSchedule(db, actor, { ...revert, version: restored.version }, at(21.7)), { status: 403 });
  const renamed = await saveSchedule(db, actor, { schedule_id: plan.id, version: restored.version, title: "検算" }, at(21.8));
  assert.deepEqual(renamed.workflow, delegated);
  const run = (await tasks()).find(row => row.scheduledAt?.getTime() === +at(22))!;
  await recordEvent(db, actor, run.id, "claim", {});
  const child = (await tasks()).find(row => row.parentId === run.id)!;
  assert.equal(child.assignedAgentId, "c");
  await assert.rejects(recordEvent(db, actor, child.id, "claim", {}), { status: 409 });
  await recordEvent(db, reviewer, child.id, "claim", {});
  await recordEvent(db, reviewer, child.id, "complete", { version: 1, message: "検算済み" });
  assert.equal((await tasks()).find(row => row.parentId === run.id && row.title === "報告")!.assignedAgentId, "a");
  assert.equal(sqlite.prepare("SELECT route_intake FROM agent WHERE id='a'").get()?.route_intake, 1);
});

test("子タスクの担当設定は保存直前の権限取消でも作成・更新をまとめて取り消す", async t => {
  const { db, sqlite } = fixture(t);
  const owner = { boardId: "b", userId: "u" };
  const workflow = { overlap: "parallel" as const, steps: ["検算"], depends_on: [], step_agent_ids: ["c"] };
  const grant = () => manage(db, owner, ["agents", "a"], "PATCH", { assignScheduleSteps: true });
  const racing = new Proxy(db, {
    get(target, key, receiver) {
      if (key === "batch") sqlite.exec("UPDATE agent SET assign_schedule_steps=0 WHERE id='a'");
      return Reflect.get(target, key, receiver);
    },
  });
  await grant();
  await assert.rejects(saveSchedule(racing, actor, { ...input, workflow }, at(21.1)), { status: 409 });
  assert.deepEqual(await listSchedules(db, actor), []);
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM task").get()?.n, 0);
  await grant();
  const plan = await saveSchedule(db, actor, { ...input, workflow }, at(21.2));
  assert.deepEqual(plan.workflow, workflow);
  await assert.rejects(saveSchedule(racing, actor, { schedule_id: plan.id, version: plan.version,
    workflow: { ...workflow, step_agent_ids: [null] } }, at(21.3)), { status: 409 });
  assert.equal((await listSchedules(db, actor))[0].version, plan.version);
  await grant();
  await manage(db, owner, ["agents", "a"], "DELETE", {});
  assert.equal(sqlite.prepare("SELECT assign_schedule_steps FROM agent WHERE id='a'").get()?.assign_schedule_steps, 0);
});

test("工程の担当候補は有効な自ボードの別AIに限り、無効化と権限取消をすぐに反映する", async t => {
  const { db, sqlite } = fixture(t);
  const owner = { boardId: "b", userId: "u" };
  const assign = (id: string) => saveSchedule(db, actor, {
    ...input, workflow: { overlap: "parallel", steps: ["検算"], depends_on: [], step_agent_ids: [id] },
  }, at(21.5));
  sqlite.exec("INSERT INTO agent(id, board_id, name, created_at, source_agent_id) VALUES ('proxy','b','代理',0,'d')");
  await manage(db, owner, ["agents", "a"], "PATCH", { assignScheduleSteps: true });
  assert.deepEqual(await listScheduleStepCandidates(db, actor), [{ id: "c", name: "AI" }]);
  await assert.rejects(assign("proxy"), { status: 400 });
  await manage(db, owner, ["agents", "c"], "DELETE", {});
  assert.deepEqual(await listScheduleStepCandidates(db, actor), []);
  await assert.rejects(assign("c"), { status: 400 });
  await manage(db, owner, ["agents", "a"], "DELETE", {});
  assert.equal(await listScheduleStepCandidates(db, actor), undefined);
});

test("工程ごとの開始タイミングを相対日数と時刻で制御し、待機中の着手拒否・遅延起算・親の停滞抑止・版固定を検証する", async (t) => {
  const { sqlite, db } = fixture(t);
  const owner = { boardId: "b", userId: "u" };
  const daily19 = {
    title: "夜の配信ワークフロー",
    brief: { goal: "翌日まで段階実行する", work: "3工程を順に処理する", done: "最終報告を残す" },
    time_zone: "Asia/Tokyo",
    rule: { frequency: "daily" as const, hour: 19, minute: 0 },
  };
  const workflow = {
    overlap: "parallel" as const,
    depends_on: [],
    steps: ["下準備", "当日確認", "翌日共有", "翌日午前仕上げ"],
    step_starts: [
      null,
      { day_offset: 0, hour: 21, minute: 30 },
      { day_offset: 1 },
      { day_offset: 1, hour: 9, minute: 15 },
    ],
  };

  // Validation: length mismatch, earlier than parent, earlier than previous step (including across null).
  await assert.rejects(
    saveSchedule(db, actor, { ...daily19, workflow: { ...workflow, step_starts: [null] } }, at(10)),
    { status: 400 },
  );
  await assert.rejects(
    saveSchedule(db, actor, {
      ...daily19,
      workflow: { ...workflow, step_starts: [{ day_offset: 0, hour: 18, minute: 59 }, null, null, null] },
    }, at(10)),
    { status: 400 },
  );
  await assert.rejects(
    saveSchedule(db, actor, {
      ...daily19,
      workflow: { ...workflow, step_starts: [null, { day_offset: 1, hour: 10, minute: 0 }, null, { day_offset: 1, hour: 9, minute: 59 }] },
    }, at(10)),
    { status: 400 },
  );

  const plan = await saveSchedule(db, actor, { ...daily19, workflow }, at(10));
  assert.deepEqual(plan.workflow, workflow);

  // Updating ONLY rule to 22:00 conflicts with stored step 2 (day 0 21:30) and must be rejected.
  await assert.rejects(
    saveSchedule(db, actor, {
      schedule_id: plan.id,
      version: plan.version,
      rule: { frequency: "daily", hour: 22, minute: 0 },
    }, at(10.5)),
    { status: 400 },
  );
  // Updating ONLY rule to 20:00 stays valid (<= 21:30) and preserves step_starts.
  const shifted = await saveSchedule(db, actor, {
    schedule_id: plan.id,
    version: plan.version,
    rule: { frequency: "daily", hour: 20, minute: 0 },
  }, at(10.6));
  assert.deepEqual(shifted.workflow, workflow);
  // Move back to 19:00 for the scenario run.
  const restored = await saveSchedule(db, actor, {
    schedule_id: plan.id,
    version: shifted.version,
    rule: { frequency: "daily", hour: 19, minute: 0 },
  }, at(10.7));

  const all = (now?: Date) => listTasks(db, actor, new URLSearchParams(), undefined, false, now);
  const run = (await all(at(19))).find((row) => row.scheduleId === plan.id && row.scheduledAt?.getTime() === +at(19))!;
  assert.ok(run);

  // Claim parent at 19:00 -> Step 1 created with stepStartAt=null and immediately claimable.
  await recordEvent(db, actor, run.id, "claim", {}, undefined, at(19));
  const stepByTitle = async (title: string, now?: Date) =>
    (await all(now)).find((row) => row.parentId === run.id && row.title === title)!;
  const step1 = await stepByTitle("下準備", at(19));
  assert.equal(step1.stepStartAt, null);
  assert.ok((await listTasks(db, actor, new URLSearchParams("assigned_only=true"), undefined, false, at(19))).some((r) => r.id === step1.id));

  await recordEvent(db, actor, step1.id, "claim", {}, undefined, at(19.1));
  await recordEvent(db, actor, step1.id, "complete", { version: 1, message: "下準備完了" }, undefined, at(19.2));

  // Step 2 created at 19:12 with stepStartAt = Day 0 21:30 JST.
  const step2 = await stepByTitle("当日確認", at(19.2));
  const step2Start = at(21.5);
  assert.equal(step2.stepStartAt?.getTime(), step2Start.getTime());

  // Pinning check: edit schedule's step_starts after run already started; run must keep original pinned revision.
  await saveSchedule(db, actor, {
    schedule_id: plan.id,
    version: restored.version,
    workflow: { ...workflow, step_starts: [null, null, { day_offset: 5, hour: 12, minute: 0 }, null] },
  }, at(19.5));

  // Before 21:30 (at 21:29:59.999): excluded from assigned_only, claimable_only, claimableTasks, pendingActions, inbox.
  const justBefore = new Date(step2Start.getTime() - 1);
  assert.equal((await listTasks(db, actor, new URLSearchParams("assigned_only=true"), undefined, false, justBefore)).some((r) => r.id === step2.id), false);
  assert.equal((await listTasks(db, actor, new URLSearchParams("claimable_only=true"), undefined, false, justBefore)).some((r) => r.id === step2.id), false);
  assert.equal((await claimableTasks(db, actor.agentId, justBefore)).some((r) => r.taskId === step2.id), false);
  assert.equal((await getPendingActions(db, actor, { limit: 20, offset: 0 }, justBefore)).actions.some((a) => a.id === step2.id), false);

  // Claiming before start time fails with 409 and specific message.
  await assert.rejects(
    recordEvent(db, actor, step2.id, "claim", {}, undefined, justBefore),
    (err: unknown) => taskErrorStatus(err) === 409 && err instanceof Error && err.message.includes("開始時刻になっていません"),
  );

  // Parent claimed at 19:00 is > 1h old at 20:30, yet must NOT be flagged stalled while step 2 waits for 21:30.
  const parentAt2030 = (await all(at(20.5))).find((row) => row.id === run.id)!;
  assert.equal(parentAt2030.stalled, false);
  assert.equal((await getPendingActions(db, actor, { limit: 20, offset: 0 }, at(20.5))).actions.some((a) => a.id === run.id && a.reason === "stalled"), false);
  assert.equal((await listTodoNotices(db, owner, at(20.5))).some((n) => n.kind === "stalled" && n.taskId === run.id), false);

  // At exact 21:30 boundary: step 2 becomes assigned_ready (NOT falsely assigned_overdue despite created_at 19:12).
  assert.ok((await listTasks(db, actor, new URLSearchParams("assigned_only=true"), undefined, false, step2Start)).some((r) => r.id === step2.id));
  assert.ok((await claimableTasks(db, actor.agentId, step2Start)).some((r) => r.taskId === step2.id));
  const pendingAtStart = await getPendingActions(db, actor, { limit: 20, offset: 0 }, step2Start);
  const step2Action = pendingAtStart.actions.find((a) => a.id === step2.id)!;
  assert.equal(step2Action.reason, "assigned_ready");
  assert.equal(step2Action.since.getTime(), step2Start.getTime());

  // 1 hour after step2Start (22:30): step 2 becomes assigned_overdue anchored at 21:30.
  const oneHourLater = new Date(step2Start.getTime() + HOUR);
  const overduePage = await getPendingActions(db, actor, { limit: 20, offset: 0 }, oneHourLater);
  assert.equal(overduePage.actions.find((a) => a.id === step2.id)?.reason, "assigned_overdue");
  assert.equal((await agentInbox(db, actor, oneHourLater)).assigned_overdue, 1);

  // Claim and complete step 2 at 21:40 -> Step 3 created using pinned revision ({ day_offset: 1 } => next day 00:00 JST).
  await recordEvent(db, actor, step2.id, "claim", {}, undefined, at(21.6));
  await recordEvent(db, actor, step2.id, "complete", { version: 1, message: "確認済み" }, undefined, at(21.7));
  const step3 = await stepByTitle("翌日共有", at(21.7));
  const nextMidnight = at(24);
  assert.equal(step3.stepStartAt?.getTime(), nextMidnight.getTime());

  // Step 3 completed late (next day 10:00, after step 4's 09:15) -> Step 4 is immediately ready, not overdue.
  await recordEvent(db, actor, step3.id, "claim", {}, undefined, at(24));
  const lateFinish = at(24 + 10);
  await recordEvent(db, actor, step3.id, "complete", { version: 1, message: "共有完了" }, undefined, lateFinish);
  const step4 = await stepByTitle("翌日午前仕上げ", lateFinish);
  const step4Start = new Date(at(24 + 9).getTime() + 15 * 60_000);
  assert.equal(step4.stepStartAt?.getTime(), step4Start.getTime());
  const latePage = await getPendingActions(db, actor, { limit: 20, offset: 0 }, lateFinish);
  assert.equal(latePage.actions.find((a) => a.id === step4.id)?.reason, "assigned_ready");
  assert.equal(latePage.actions.find((a) => a.id === step4.id)?.since.getTime(), lateFinish.getTime());

  // Atomic INSERT SQL guard: if step_start_at becomes future between service read and INSERT, claim still aborts.
  const racing = new Proxy(db, {
    get(target, key, receiver) {
      if (key === "insert") {
        sqlite.prepare("UPDATE task SET step_start_at = ? WHERE id = ?").run(lateFinish.getTime() + 60_000, step4.id);
      }
      return Reflect.get(target, key, receiver);
    },
  });
  await assert.rejects(
    recordEvent(racing, actor, step4.id, "claim", {}, undefined, lateFinish),
    (err: unknown) => taskErrorStatus(err) === 409,
  );
  assert.equal((await detail(db, actor, step4.id)).status, "pending");
});

test("resolveStepStartAt は月またぎ・うるう年・夏時間の切替を予定のタイムゾーンで正しく解決する", () => {
  // Month boundary: 2026-05-31 19:00 JST + 1 day 09:00 => 2026-06-01 09:00 JST
  assert.equal(
    resolveStepStartAt(Date.parse("2026-05-31T19:00:00+09:00"), "Asia/Tokyo", { day_offset: 1, hour: 9, minute: 0 }).toISOString(),
    "2026-06-01T00:00:00.000Z",
  );
  // Leap year: 2024-02-28 19:00 JST + 1 day (time omitted => 00:00) => 2024-02-29 00:00 JST
  assert.equal(
    resolveStepStartAt(Date.parse("2024-02-28T19:00:00+09:00"), "Asia/Tokyo", { day_offset: 1 }).toISOString(),
    "2024-02-28T15:00:00.000Z",
  );
  // DST spring-forward in America/New_York: 2026-03-08 02:30 doesn't exist -> shifts forward to 03:30 EDT (-04:00)
  assert.equal(
    resolveStepStartAt(Date.parse("2026-03-07T19:00:00-05:00"), "America/New_York", { day_offset: 1, hour: 2, minute: 30 }).toISOString(),
    "2026-03-08T07:30:00.000Z",
  );
  // DST fall-back in America/New_York: 2026-11-01 01:30 occurs twice -> picks earlier EDT (-04:00)
  assert.equal(
    resolveStepStartAt(Date.parse("2026-10-31T19:00:00-04:00"), "America/New_York", { day_offset: 1, hour: 1, minute: 30 }).toISOString(),
    "2026-11-01T05:30:00.000Z",
  );
  // Year boundary: 2026-12-31 23:00 JST + 1 day 09:00 => 2027-01-01 09:00 JST
  assert.equal(
    resolveStepStartAt(Date.parse("2026-12-31T23:00:00+09:00"), "Asia/Tokyo", { day_offset: 1, hour: 9, minute: 0 }).toISOString(),
    "2027-01-01T00:00:00.000Z",
  );
  // Timezones where local date differs from UTC date (UTC-10 and UTC+14).
  assert.equal(
    resolveStepStartAt(Date.parse("2026-05-01T22:00:00-10:00"), "Pacific/Honolulu", { day_offset: 1, hour: 8, minute: 0 }).toISOString(),
    "2026-05-02T18:00:00.000Z",
  );
  assert.equal(
    resolveStepStartAt(Date.parse("2026-05-02T01:00:00+14:00"), "Pacific/Kiritimati", { day_offset: 0, hour: 2, minute: 0 }).toISOString(),
    "2026-05-01T12:00:00.000Z",
  );
  // Monotonic safety clamp: even if a DST gap/edge yields an earlier wall instant, never return < parentScheduledAtMs.
  const springShiftedParent = Date.parse("2026-03-08T03:30:00-04:00");
  assert.equal(
    resolveStepStartAt(springShiftedParent, "America/New_York", { day_offset: 0, hour: 3, minute: 0 }).getTime(),
    springShiftedParent,
  );
});

test("遅延子タスクの開始前・猶予1時間・正常作業中・人への質問中は親を停滞扱いせず、放置・停滞・停止・返信放置・中止で親停滞を検知する", async (t) => {
  const { db } = fixture(t);
  const owner = { boardId: "b", userId: "u" };
  const healthStalled = async (now: Date) => {
    const q = healthQueries(db, now);
    const [beats, active, [emails], [web], [reminders], [overdueEmails], [events]] = await db.batch([
      q.beats, q.active, q.emails, q.web, q.reminders, q.overdueEmails, q.events,
    ]);
    return formatHealth(beats, active, emails, web, reminders, overdueEmails, events, now).stalled;
  };
  const parentStalled = async (parentId: string, now: Date) => {
    const rows = await listTasks(db, actor, new URLSearchParams(), undefined, false, now);
    const listed = rows.find((r) => r.id === parentId)!.stalled;
    const inbox = (await getPendingActions(db, actor, { limit: 20, offset: 0 }, now)).actions.some(
      (a) => a.id === parentId && a.reason === "stalled",
    );
    const notice = (await listTodoNotices(db, owner, now)).some(
      (n) => n.kind === "stalled" && n.taskId === parentId,
    );
    assert.equal(listed, inbox);
    assert.equal(listed, notice);
    return listed;
  };

  // Control: an immediate child (step_start_at IS NULL) must NOT suppress parent stall detection, even while in_progress.
  const immediatePlan = await saveSchedule(db, actor, {
    title: "通常フロー",
    brief: { goal: "即時実行", work: "すぐ作業", done: "完了" },
    time_zone: "Asia/Tokyo",
    rule: { frequency: "daily", hour: 10, minute: 0 },
    workflow: { overlap: "parallel", depends_on: [], steps: ["即時工程"] },
  }, at(9));
  const immRun = (await listTasks(db, actor, new URLSearchParams(), undefined, false, at(10)))
    .find((r) => r.scheduleId === immediatePlan.id)!;
  await recordEvent(db, actor, immRun.id, "claim", {}, undefined, at(10));
  const immChild = (await listTasks(db, actor, new URLSearchParams(), undefined, false, at(10)))
    .find((r) => r.parentId === immRun.id)!;
  await recordEvent(db, actor, immChild.id, "claim", {}, undefined, at(10.5));
  assert.equal(await parentStalled(immRun.id, at(11.1)), true);
  // Clean up control run so healthStalled only reflects the delayed workflow below.
  await recordEvent(db, actor, immChild.id, "complete", { version: 1, message: "制御完了" }, undefined, at(11.2));
  await recordEvent(db, actor, immRun.id, "complete", { version: 1, message: "制御親完了" }, undefined, at(11.3));

  // Delayed workflow: parent at 19:00, step 0 starts next day 09:00.
  const plan = await saveSchedule(db, actor, {
    title: "翌朝引継ワークフロー",
    brief: { goal: "翌朝へ引き継ぐ", work: "準備と翌朝処理", done: "完了" },
    time_zone: "Asia/Tokyo",
    rule: { frequency: "daily", hour: 19, minute: 0 },
    workflow: {
      overlap: "parallel",
      depends_on: [],
      steps: ["翌朝処理"],
      step_starts: [{ day_offset: 1, hour: 9, minute: 0 }],
    },
  }, at(12));
  const run = (await listTasks(db, actor, new URLSearchParams(), undefined, false, at(19)))
    .find((r) => r.scheduleId === plan.id)!;
  await recordEvent(db, actor, run.id, "claim", {}, undefined, at(19));
  const step0 = (await listTasks(db, actor, new URLSearchParams(), undefined, false, at(19)))
    .find((r) => r.parentId === run.id)!;
  const wakeAt = at(24 + 9); // Next day 09:00 JST

  // 1) Before wakeAt (20:30, next day 08:59): parent is NOT stalled.
  assert.equal(await parentStalled(run.id, at(20.5)), false);
  assert.equal(await parentStalled(run.id, new Date(wakeAt.getTime() - 60_000)), false);
  assert.equal(await healthStalled(new Date(wakeAt.getTime() - 60_000)), 0);

  // 2) Exact wakeAt (09:00) and mid-grace window (09:30): step0 is assigned_ready AND parent stays NOT stalled.
  assert.equal(await parentStalled(run.id, wakeAt), false);
  assert.equal(await parentStalled(run.id, new Date(wakeAt.getTime() + 30 * 60_000)), false);
  assert.equal(await healthStalled(new Date(wakeAt.getTime() + 30 * 60_000)), 0);
  const actionsAtWake = await getPendingActions(db, actor, { limit: 20, offset: 0 }, wakeAt);
  assert.equal(actionsAtWake.actions.find((a) => a.id === step0.id)?.reason, "assigned_ready");
  assert.equal(actionsAtWake.actions.some((a) => a.id === run.id && a.reason === "stalled"), false);

  // 3) Past 1h grace window (10:00) while still unclaimed: step0 is assigned_overdue AND parent becomes stalled.
  const pastGrace = new Date(wakeAt.getTime() + HOUR);
  assert.equal(await parentStalled(run.id, pastGrace), true);
  assert.equal(await healthStalled(pastGrace), 1);

  // 4) AI claims step0 at 09:05 -> actively working on schedule (09:30): parent is NOT stalled.
  await recordEvent(db, actor, step0.id, "claim", {}, undefined, new Date(wakeAt.getTime() + 5 * 60_000));
  assert.equal(await parentStalled(run.id, new Date(wakeAt.getTime() + 30 * 60_000)), false);

  // 5) If step0 itself stalls (10:10, > 1h since 09:05): parent IS flagged stalled again.
  assert.equal(await parentStalled(run.id, new Date(wakeAt.getTime() + 65 * 60_000)), true);

  // 6) Step0 asks human question at 09:40 -> while waiting for human answer (11:30), parent is NOT stalled.
  const asked = await recordEvent(
    db, actor, step0.id, "questions",
    { version: 1, message: "このまま配信してよいですか？", questionType: "text" },
    undefined,
    new Date(wakeAt.getTime() + 40 * 60_000),
  );
  const qId = asked.events.at(-1)!.id;
  assert.equal(await parentStalled(run.id, new Date(wakeAt.getTime() + 150 * 60_000)), false);

  // 7) Human replies at 11:35 -> child now awaits AI resume (latest_kind='reply'), so parent stall resumes.
  await recordEvent(
    db, owner, step0.id, "replies",
    { version: 2, questionId: qId, message: "配信してください" },
    undefined,
    new Date(wakeAt.getTime() + 155 * 60_000),
  );
  assert.equal(await parentStalled(run.id, new Date(wakeAt.getTime() + 160 * 60_000)), true);

  // 8) AI resumes step0 at 11:40 -> parent not stalled while active; owner pauses step0 -> parent stalls.
  await recordEvent(
    db, actor, step0.id, "resume",
    { version: 3, message: "再開します" },
    undefined,
    new Date(wakeAt.getTime() + 160 * 60_000),
  );
  assert.equal(await parentStalled(run.id, new Date(wakeAt.getTime() + 170 * 60_000)), false);
  await changeWork(db, owner, step0.id, { kind: "pause", version: 4 });
  assert.equal(await parentStalled(run.id, new Date(wakeAt.getTime() + 175 * 60_000)), true);

  // 9) Cancelling the delayed child removes suppression too.
  const pausedVersion = (await detail(db, owner, step0.id)).version;
  await controlTask(db, owner, step0.id, "cancel", { version: pausedVersion });
  assert.equal(await parentStalled(run.id, new Date(wakeAt.getTime() + 180 * 60_000)), true);
});

test("工程0の開始時刻指定・複数AI割当・担当変更・担当AI削除後の未割当フォールバックと自動再開完了の時刻刻印を検証する", async (t) => {
  const { sqlite, db } = fixture(t);
  const owner = { boardId: "b", userId: "u" };
  const agentB = { boardId: "b", agentId: "c" };
  sqlite.exec("INSERT INTO agent(id,board_id,name,created_at) VALUES('e','b','AI-E',0)");
  await manage(db, owner, ["agents", "a"], "PATCH", { assignScheduleSteps: true });

  const plan = await saveSchedule(db, actor, {
    title: "多段AI連携",
    brief: { goal: "別AIで段階実行", work: "3工程を実行", done: "報告完了" },
    time_zone: "Asia/Tokyo",
    rule: { frequency: "daily", hour: 19, minute: 0 },
    workflow: {
      overlap: "parallel",
      depends_on: [],
      steps: ["工程0・当日20時", "工程1・翌日09時", "工程2・翌日10時"],
      step_agent_ids: ["c", "e", null],
      step_starts: [
        { day_offset: 0, hour: 20, minute: 0 },
        { day_offset: 1, hour: 9, minute: 0 },
        { day_offset: 1, hour: 10, minute: 0 },
      ],
    },
  }, at(10));

  const run = (await listTasks(db, actor, new URLSearchParams(), undefined, false, at(19)))
    .find((r) => r.scheduleId === plan.id)!;
  await recordEvent(db, actor, run.id, "claim", {}, undefined, at(19));

  // Step 0 assigned to agentB ("c") with stepStartAt = Day 0 20:00.
  const step0 = (await listTasks(db, agentB, new URLSearchParams(), undefined, false, at(19)))
    .find((r) => r.parentId === run.id && r.title === "工程0・当日20時")!;
  assert.equal(step0.assignedAgentId, "c");
  assert.equal(step0.stepStartAt?.getTime(), at(20).getTime());
  assert.equal((await listTasks(db, agentB, new URLSearchParams("assigned_only=true"), undefined, false, at(19.5))).some((r) => r.id === step0.id), false);
  await assert.rejects(
    recordEvent(db, agentB, step0.id, "claim", {}, undefined, at(19.5)),
    (err: unknown) => taskErrorStatus(err) === 409 && err instanceof Error && err.message.includes("開始時刻"),
  );
  await assert.rejects(
    recordEvent(db, actor, step0.id, "claim", {}, undefined, at(19.5)),
    (err: unknown) => taskErrorStatus(err) === 409 && err instanceof Error && err.message.includes("別の AI"),
  );

  // Reassign step 0 from agentB to actor ("a") at 19:45 -> stepStartAt stays 20:00 and blocks until 20:00.
  await assignTask(db, owner, step0.id, { agentId: "a", assignmentVersion: step0.assignmentVersion });
  await assert.rejects(
    recordEvent(db, actor, step0.id, "claim", {}, undefined, new Date(at(20).getTime() - 1)),
    (err: unknown) => taskErrorStatus(err) === 409 && err instanceof Error && err.message.includes("開始時刻"),
  );
  await recordEvent(db, actor, step0.id, "claim", {}, undefined, at(20));

  // Disable agent "e" BEFORE step 0 finishes via review approval + direct auto-resume complete.
  await manage(db, owner, ["agents", "e"], "DELETE", {});
  const reviewQ = await recordEvent(
    db, actor, step0.id, "questions",
    { version: 1, message: "工程0の成果を確認してください", questionType: "review" },
    undefined,
    at(20.1),
  );
  await recordEvent(
    db, owner, step0.id, "replies",
    { version: 2, questionId: reviewQ.events.at(-1)!.id, message: "承認します", reviewDecision: "approve" },
    undefined,
    at(20.2),
  );
  // Auto-resume completion (version 3 -> inserts resume + complete + assignStep atomically).
  await recordEvent(db, actor, step0.id, "complete", { version: 3, message: "工程0完了" }, undefined, at(20.3));

  // Step 1 must have assignedAgentId=null (deleted agent "e") AND stepStartAt = Day 1 09:00.
  const step1 = (await listTasks(db, actor, new URLSearchParams(), undefined, false, at(20.3)))
    .find((r) => r.parentId === run.id && r.title === "工程1・翌日09時")!;
  assert.equal(step1.assignedAgentId, null);
  assert.equal(step1.stepStartAt?.getTime(), at(24 + 9).getTime());
  // Even with assignedOnly=false, unassigned step1 cannot be claimed before 09:00!
  assert.equal(
    (await listTasks(db, actor, new URLSearchParams("claimable_only=true"), undefined, false, new Date(at(24 + 9).getTime() - 1)))
      .some((r) => r.id === step1.id),
    false,
  );
  await assert.rejects(
    recordEvent(db, actor, step1.id, "claim", { assignedOnly: false }, undefined, new Date(at(24 + 9).getTime() - 1)),
    (err: unknown) => taskErrorStatus(err) === 409 && err instanceof Error && err.message.includes("開始時刻"),
  );
  // At 09:00, step1 is claimable_only (not assigned_only) and claim with assignedOnly=false succeeds.
  assert.equal(
    (await listTasks(db, actor, new URLSearchParams("claimable_only=true"), undefined, false, at(24 + 9)))
      .some((r) => r.id === step1.id),
    true,
  );
  assert.equal(
    (await listTasks(db, actor, new URLSearchParams("assigned_only=true"), undefined, false, at(24 + 9)))
      .some((r) => r.id === step1.id),
    false,
  );
  await recordEvent(db, actor, step1.id, "claim", { assignedOnly: false }, undefined, at(24 + 9));
  await recordEvent(db, actor, step1.id, "complete", { version: 1, message: "工程1完了" }, undefined, at(24 + 9.2));

  // Step 2 inherits parent's pilot ("a") and gets stepStartAt = Day 1 10:00.
  const step2 = (await listTasks(db, actor, new URLSearchParams(), undefined, false, at(24 + 9.2)))
    .find((r) => r.parentId === run.id && r.title === "工程2・翌日10時")!;
  assert.equal(step2.assignedAgentId, "a");
  assert.equal(step2.stepStartAt?.getTime(), at(24 + 10).getTime());
});

test("直列(serial)で日をまたぐ工程が次回実行を待たせ、次回の工程時刻は次回自身の予定日基準で解決される", async (t) => {
  const { db } = fixture(t);
  const plan = await saveSchedule(db, actor, {
    title: "日跨ぎ直列バッチ",
    brief: { goal: "前回完了を待つ", work: "翌夜仕上げまで直列実行", done: "完了" },
    time_zone: "Asia/Tokyo",
    rule: { frequency: "daily", hour: 19, minute: 0 },
    workflow: {
      overlap: "serial",
      depends_on: [],
      steps: ["翌夜仕上げ"],
      step_starts: [{ day_offset: 1, hour: 20, minute: 0 }],
    },
  }, at(10));
  const day2Str = jstDate(at(24));
  await generateDay(db, day2Str, at(24));
  const runs = (await listTasks(db, actor, new URLSearchParams(), undefined, false, at(24 + 19)))
    .filter((r) => r.scheduleId === plan.id)
    .sort((a, b) => a.scheduledAt!.getTime() - b.scheduledAt!.getTime());
  assert.equal(runs.length, 2);
  const [run1, run2] = runs;

  // Claim Day 1 run at Day 1 19:00 -> step waits until Day 2 20:00.
  await recordEvent(db, actor, run1.id, "claim", {}, undefined, at(19));
  const run1Step = (await listTasks(db, actor, new URLSearchParams(), undefined, false, at(19)))
    .find((r) => r.parentId === run1.id)!;
  assert.equal(run1Step.stepStartAt?.getTime(), at(24 + 20).getTime());

  // At Day 2 19:30, Day 2 run is still blocked by Day 1's unfinished run.
  await assert.rejects(
    recordEvent(db, actor, run2.id, "claim", {}, undefined, at(24 + 19.5)),
    (err: unknown) => taskErrorStatus(err) === 409 && err instanceof Error && err.message.includes("先行タスク"),
  );

  // Finish Day 1 step and parent at Day 2 20:15 -> Day 2 unblocks and gets claimed at Day 2 20:15.
  await recordEvent(db, actor, run1Step.id, "claim", {}, undefined, at(24 + 20));
  await recordEvent(db, actor, run1Step.id, "complete", { version: 1, message: "1日目工程完了" }, undefined, at(24 + 20.1));
  await recordEvent(db, actor, run1.id, "complete", { version: 1, message: "1日目完了" }, undefined, at(24 + 20.2));

  await recordEvent(db, actor, run2.id, "claim", {}, undefined, at(24 + 20.25));
  const run2Step = (await listTasks(db, actor, new URLSearchParams(), undefined, false, at(24 + 20.25)))
    .find((r) => r.parentId === run2.id)!;
  // Anchored to Day 2's scheduledAt (Day 2 19:00) + 1 day 20:00 => Day 3 20:00!
  assert.equal(run2Step.stepStartAt?.getTime(), at(48 + 20).getTime());
});

test("毎時・月末・30日後・同刻連続・設定解除・assignScheduleSteps無権限での step_starts 設定を検証する", async (t) => {
  const { db } = fixture(t);

  // 1) Agent WITHOUT assignScheduleSteps permission CAN configure step_starts (no delegation involved).
  const hourly = await saveSchedule(db, actor, {
    title: "毎時集計",
    brief: { goal: "毎時集める", work: "当日最終後に締める", done: "締め完了" },
    time_zone: "Asia/Tokyo",
    rule: { frequency: "hourly", minute: 30 },
    workflow: {
      overlap: "parallel",
      depends_on: [],
      steps: ["当日最終締め", "同刻確認", "翌日精算"],
      step_starts: [
        { day_offset: 0, hour: 23, minute: 30 },
        { day_offset: 0, hour: 23, minute: 30 },
        { day_offset: 1 },
      ],
    },
  }, at(0));
  // 23:29 on hourly :30 must be rejected.
  await assert.rejects(
    saveSchedule(db, actor, {
      schedule_id: hourly.id,
      version: hourly.version,
      workflow: {
        overlap: "parallel",
        depends_on: [],
        steps: ["早すぎる"],
        step_starts: [{ day_offset: 0, hour: 23, minute: 29 }],
      },
    }, at(0.1)),
    { status: 400 },
  );
  // Both 00:30 and 23:30 occurrences resolve step 0 to same day 23:30.
  const hourlyRuns = (await listTasks(db, actor, new URLSearchParams(), undefined, false, at(23.5)))
    .filter((r) => r.scheduleId === hourly.id)
    .sort((a, b) => a.scheduledAt!.getTime() - b.scheduledAt!.getTime());
  const firstHourly = hourlyRuns[0]!;
  const lastHourly = hourlyRuns.at(-1)!;
  await recordEvent(db, actor, firstHourly.id, "claim", {}, undefined, at(0.5));
  const firstStep0 = (await listTasks(db, actor, new URLSearchParams(), undefined, false, at(0.5)))
    .find((r) => r.parentId === firstHourly.id)!;
  assert.equal(firstStep0.stepStartAt?.getTime(), at(23.5).getTime());
  await recordEvent(db, actor, lastHourly.id, "claim", {}, undefined, at(23.5));
  const lastStep0 = (await listTasks(db, actor, new URLSearchParams(), undefined, false, at(23.5)))
    .find((r) => r.parentId === lastHourly.id)!;
  assert.equal(lastStep0.stepStartAt?.getTime(), at(23.5).getTime());

  // Consecutive identical timestamp (23:30 -> 23:30): once step 0 finishes at 23:35, step 1 is immediately ready.
  await recordEvent(db, actor, lastStep0.id, "claim", {}, undefined, at(23.5));
  await recordEvent(db, actor, lastStep0.id, "complete", { version: 1, message: "締め済み" }, undefined, at(23.6));
  const lastStep1 = (await listTasks(db, actor, new URLSearchParams(), undefined, false, at(23.6)))
    .find((r) => r.parentId === lastHourly.id && r.title === "同刻確認")!;
  assert.equal(lastStep1.stepStartAt?.getTime(), at(23.5).getTime());
  await recordEvent(db, actor, lastStep1.id, "claim", {}, undefined, at(23.6));

  // 2) Monthly "last" + max offset 30 days 23:59 across short February (2026-01-31 -> 2026-03-02 23:59 JST).
  const jan31 = new Date("2026-01-31T10:00:00+09:00");
  const monthly = await saveSchedule(db, actor, {
    title: "月末請求フロー",
    brief: { goal: "30日後に回収確認", work: "請求と回収確認", done: "確認完了" },
    time_zone: "Asia/Tokyo",
    rule: { frequency: "monthly", day_of_month: "last", hour: 19, minute: 0 },
    workflow: {
      overlap: "parallel",
      depends_on: [],
      steps: ["30日後回収確認"],
      step_starts: [{ day_offset: 30, hour: 23, minute: 59 }],
    },
  }, jan31);
  const janRun = (await listTasks(db, actor, new URLSearchParams(), undefined, false, new Date("2026-01-31T19:00:00+09:00")))
    .find((r) => r.scheduleId === monthly.id)!;
  await recordEvent(db, actor, janRun.id, "claim", {}, undefined, new Date("2026-01-31T19:00:00+09:00"));
  const mar2Step = (await listTasks(db, actor, new URLSearchParams(), undefined, false, new Date("2026-01-31T19:00:00+09:00")))
    .find((r) => r.parentId === janRun.id)!;
  assert.equal(mar2Step.stepStartAt?.getTime(), Date.parse("2026-03-02T23:59:00+09:00"));

  // 3) Clearing step_starts by editing workflow without step_starts makes future runs immediate.
  const cleared = await saveSchedule(db, actor, {
    schedule_id: monthly.id,
    version: monthly.version,
    workflow: { overlap: "parallel", depends_on: [], steps: ["即時確認"] },
  }, new Date("2026-02-01T10:00:00+09:00"));
  assert.equal(cleared.workflow?.step_starts, undefined);
  await generateDay(db, "2026-02-28", new Date("2026-02-28T00:00:00+09:00"));
  const febRun = (await listTasks(db, actor, new URLSearchParams(), undefined, false, new Date("2026-02-28T19:00:00+09:00")))
    .find((r) => r.scheduleId === monthly.id && r.scheduledAt?.getTime() === Date.parse("2026-02-28T19:00:00+09:00"))!;
  await recordEvent(db, actor, febRun.id, "claim", {}, undefined, new Date("2026-02-28T19:00:00+09:00"));
  const febStep = (await listTasks(db, actor, new URLSearchParams(), undefined, false, new Date("2026-02-28T19:00:00+09:00")))
    .find((r) => r.parentId === febRun.id)!;
  assert.equal(febStep.stepStartAt, null);
});

test("共有プロジェクトの代理AI実行と先行タスク(blockedBy)併用時の待機制御・Todo通知を検証する", async (t) => {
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
      ('u','オーナー','u@example.test',1,1),
      ('v','メンバー','v@example.test',1,1);
  `);
  migrateDomain(sqlite);
  sqlite.exec(`
    INSERT INTO board VALUES ('b','u',0),('other','v',0);
    INSERT INTO board_plan(board_id,plan_id,tier,updated_at) VALUES ('b','pro','premium',0),('other','pro','premium',0);
    INSERT INTO agent(id,board_id,name,created_at) VALUES('a','b','AI-Owner',0),('d','other','AI-Member',0);
  `);
  const db = localDatabase(sqlite);
  const owner = { boardId: "b", userId: "u" };
  const member = { boardId: "other", userId: "v" };
  const memberAgent = { boardId: "other", agentId: "d" };

  // Create shared project and invite member as editor.
  const proj = await saveProject(db, owner, { name: "共有ワークフロー", color: "#2563eb" });
  const invite = await createInviteLink(
    db, owner, proj.id,
    { role: "editor", expiresInDays: 7, maxUses: 1 },
    { origin: "https://taka.example.test", now: at(9) },
  );
  await acceptInviteToken(
    db, member,
    { token: invite.url.split("/invite/")[1]! },
    { email: "v@example.test", emailVerified: true },
    at(9),
  );

  // Member's AI creates a schedule with step_starts in the shared project.
  const plan = await saveSchedule(db, memberAgent, {
    title: "共有夜間バッチ",
    project_id: proj.id,
    brief: { goal: "共有プロジェクトで翌朝処理", work: "準備と翌朝報告", done: "報告完了" },
    time_zone: "Asia/Tokyo",
    rule: { frequency: "daily", hour: 19, minute: 0 },
    workflow: {
      overlap: "parallel",
      depends_on: [],
      steps: ["準備", "翌朝報告"],
      step_starts: [null, { day_offset: 1, hour: 9, minute: 0 }],
    },
  }, at(10));

  const run = (await listTasks(db, memberAgent, new URLSearchParams(), undefined, false, at(19)))
    .find((r) => r.scheduleId === plan.id)!;
  assert.ok(run);
  await recordEvent(db, memberAgent, run.id, "claim", {}, undefined, at(19));
  const step0 = (await listTasks(db, memberAgent, new URLSearchParams(), undefined, false, at(19)))
    .find((r) => r.parentId === run.id && r.title === "準備")!;
  await recordEvent(db, memberAgent, step0.id, "claim", {}, undefined, at(19.1));
  await recordEvent(db, memberAgent, step0.id, "complete", { version: 1, message: "準備OK" }, undefined, at(19.2));

  // Step 1 on owner's board has stepStartAt = Day 1 09:00 and blocks member's proxy agent until 09:00.
  const step1 = (await listTasks(db, memberAgent, new URLSearchParams(), undefined, false, at(19.2)))
    .find((r) => r.parentId === run.id && r.title === "翌朝報告")!;
  assert.equal(step1.stepStartAt?.getTime(), at(24 + 9).getTime());
  assert.equal(
    (await listTasks(db, memberAgent, new URLSearchParams("assigned_only=true"), undefined, false, at(24 + 8)))
      .some((r) => r.id === step1.id),
    false,
  );
  assert.equal(
    (await getPendingActions(db, memberAgent, { limit: 20, offset: 0 }, at(24 + 8)))
      .actions.some((a) => a.id === step1.id),
    false,
  );
  await assert.rejects(
    recordEvent(db, memberAgent, step1.id, "claim", {}, undefined, at(24 + 8)),
    (err: unknown) => taskErrorStatus(err) === 409 && err instanceof Error && err.message.includes("開始時刻"),
  );

  // Add a manual prerequisite task to step1 -> complete prerequisite BEFORE 09:00 -> todo notice shows eligibility="scheduled".
  const prereqId = "11111111-1111-4111-8111-111111111111";
  sqlite.prepare(
    "INSERT INTO task(id,board_id,project_id,title,description,created_at,created_by,assigned_agent_id) VALUES (?,?,?,?,?,?,?,?)",
  ).run(prereqId, "b", proj.id, "事前チェック", "事前チェック", at(19.5).getTime(), "a", "a");
  sqlite.prepare("UPDATE task SET dependency_ids = ? WHERE id = ?").run(JSON.stringify([prereqId]), step1.id);
  await recordEvent(db, actor, prereqId, "claim", {}, undefined, at(20));
  await recordEvent(db, actor, prereqId, "complete", { version: 1, message: "チェック完了" }, undefined, at(20.5));
  const notices = await listTodoNotices(db, owner, at(20.6));
  const depNotice = notices.find((n) => n.kind === "dependency" && n.taskId === step1.id);
  assert.equal(depNotice?.kind === "dependency" ? depNotice.eligibility : undefined, "scheduled");

  // At Day 1 09:00, prerequisite is already done and start time is reached -> member's proxy agent claims cleanly!
  assert.equal(
    (await listTasks(db, memberAgent, new URLSearchParams("assigned_only=true"), undefined, false, at(24 + 9)))
      .some((r) => r.id === step1.id),
    true,
  );
  await recordEvent(db, memberAgent, step1.id, "claim", {}, undefined, at(24 + 9));
  assert.equal((await detail(db, memberAgent, step1.id)).status, "in_progress");
});
