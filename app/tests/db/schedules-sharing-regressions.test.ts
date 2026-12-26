import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { migrateDomain } from "../../scripts/domain.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import { HOUR, dayStart, jstDate, sweepDateStatus } from "../../src/server/schedules/clock.ts";
import {
  generateDay,
  listSchedules,
  manageSchedule,
  saveSchedule,
  scheduleCalendar,
} from "../../src/server/schedules/service.ts";
import { writeTask } from "../../src/server/tasks/service.ts";
import {
  createEmailInvitation,
  updateMemberRole,
  updateProjectPreferences,
} from "../../src/server/tasks/sharing.ts";
import { TaskError } from "../../src/server/tasks/validation.ts";

function setupDb(t: TestContext) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE session(userId TEXT);
    CREATE TABLE user(id TEXT PRIMARY KEY, name TEXT, email TEXT, emailVerified INTEGER NOT NULL DEFAULT 1);
    INSERT INTO user VALUES
      ('u1','所有者','u1@example.test',1),
      ('u2','編集者','u2@example.test',1),
      ('u3','招待先','u3@example.test',1);
  `);
  migrateDomain(sqlite);
  sqlite.exec(`
    INSERT INTO board VALUES ('b1','u1',0),('b2','u2',0),('b3','u3',0);
    INSERT INTO board_plan(board_id,plan_id,tier,plan_tier,updated_at) VALUES
      ('b1','pro','premium','apex',0),('b2','pro','premium','apex',0),('b3','pro','premium','apex',0);
    INSERT INTO agent(id,board_id,name,created_at) VALUES
      ('a1','b1','AI1',0),
      ('a2','b2','AI2',0);
    INSERT INTO project(id,board_id,name,color,created_at) VALUES
      ('p1','b1','共有案件','#2563eb',0),
      ('p_priv','b1','非公開案件','#64748b',0);
    INSERT INTO project_member(project_id,board_id,user_id,role,invited_by,joined_at,updated_at) VALUES
      ('p1','b1','u2','editor','u1',0,0);
  `);
  return { sqlite, db: localDatabase(sqlite) };
}

test("manageSchedule の共有編集は別プロジェクト指定をプロキシ作成前に 403 拒否し、単独 agentId: null も 400 拒否する", async (t) => {
  const { sqlite, db } = setupDb(t);
  const owner = { boardId: "b1", userId: "u1" };
  const editor = { boardId: "b2", userId: "u2" };
  const brief = { goal: "目的", work: "作業", done: "完了" };
  const now = new Date(dayStart("2026-06-10") + 1 * HOUR);

  const sched = await manageSchedule(
    db,
    owner,
    {
      title: "共有定期",
      project_id: "p1",
      agentId: "a1",
      brief,
      time_zone: "Asia/Tokyo",
      rule: { frequency: "daily", hour: 9, minute: 0 },
    },
    now,
  );

  // 1. 共有編集者が別プロジェクト p_priv へ移動しつつ agentId を渡しても、404 オラクルやプロキシ作成を行わず即座に 403 を返す
  await assert.rejects(
    manageSchedule(
      db,
      editor,
      {
        schedule_id: sched.id,
        version: sched.version,
        project_id: "p_priv",
        agentId: "a2",
      },
      new Date(now.getTime() + 60_000),
    ),
    { status: 403 },
  );
  const leakedProxy = sqlite
    .prepare("SELECT id FROM agent WHERE proxy_project_id = 'p_priv'")
    .get();
  assert.equal(leakedProxy, undefined);

  // 2. agentId: null を単独で渡した場合は無言で旧担当を維持せず 400 を返す
  await assert.rejects(
    manageSchedule(
      db,
      owner,
      {
        schedule_id: sched.id,
        version: sched.version,
        agentId: null,
      },
      new Date(now.getTime() + 120_000),
    ),
    { status: 400 },
  );
});

test("scheduleCalendar は取り下げ済み未着手回・一時停止済み予定・降格メンバーや無効AIの計画担当を誤表示しない", async (t) => {
  const { sqlite, db } = setupDb(t);
  const owner = { boardId: "b1", userId: "u1" };
  const editor = { boardId: "b2", userId: "u2" };
  const brief = { goal: "目的", work: "作業", done: "完了" };
  const day = "2026-06-10";
  const start = dayStart(day);
  const at = (h: number) => new Date(start + h * HOUR);

  const sched = await manageSchedule(
    db,
    owner,
    {
      title: "朝の点検",
      project_id: "p1",
      assignee: "owner",
      assigneeUserId: "u2",
      brief,
      time_zone: "Asia/Tokyo",
      rule: { frequency: "daily", hour: 9, minute: 0 },
    },
    at(0.5),
  );
  await generateDay(db, day, at(8));

  // 1. 一時停止後は当日の取り下げ済み未着手回も、未生成の翌日過去時刻ゴースト planned もカレンダーに出ない
  const unmaterialized = await manageSchedule(
    db,
    owner,
    {
      title: "未生成の一時停止予定",
      project_id: "p1",
      agentId: "a1",
      brief,
      time_zone: "Asia/Tokyo",
      rule: { frequency: "daily", hour: 9, minute: 30 },
    },
    at(0.5),
  );
  await manageSchedule(
    db,
    owner,
    { schedule_id: sched.id, version: sched.version, enabled: false },
    at(10),
  );
  const calPaused = await scheduleCalendar(db, owner, { month: "2026-06" }, at(10.5));
  const todayPaused = (calPaused.days[day] ?? []).filter((e) => e.scheduleId === sched.id);
  assert.deepEqual(todayPaused, []);
  assert.equal(
    (calPaused.days["2026-06-11"] ?? []).some((e) => e.scheduleId === sched.id),
    false,
  );
  // 翌日（2026-06-11）は generateDay 未実行のまま 10:00 に一時停止した場合、10:30 時点でも 09:30 のゴースト planned が出ない
  const day2 = "2026-06-11";
  const atDay2 = (h: number) => new Date(dayStart(day2) + h * HOUR);
  await manageSchedule(
    db,
    owner,
    { schedule_id: unmaterialized.id, version: unmaterialized.version, enabled: false },
    atDay2(10),
  );
  const calDay2Paused = await scheduleCalendar(db, owner, { month: "2026-06" }, atDay2(10.5));
  assert.deepEqual(
    (calDay2Paused.days[day2] ?? []).filter((e) => e.scheduleId === unmaterialized.id),
    [],
  );

  // 2. 再開直後（u2 が有効な editor の間）は翌日 planned・listSchedules ともに u2 担当・assignedToMe=true を維持し、
  //    u2 を viewer へ降格すると双方で有効な人担当・assignedToMe から外れる
  const resumed = await manageSchedule(
    db,
    owner,
    { schedule_id: sched.id, version: at(10).getTime(), enabled: true },
    at(11),
  );
  assert.equal(resumed.enabled, true);
  assert.equal(resumed.assignedToOwner, true);
  assert.equal(resumed.assigneeUserId, "u2");

  const calBeforeDemote = await scheduleCalendar(db, editor, { month: "2026-06" }, at(11.5));
  const tomorrowActive = (calBeforeDemote.days["2026-06-11"] ?? []).find((e) => e.scheduleId === sched.id);
  assert.ok(tomorrowActive);
  assert.equal(tomorrowActive.assignedToOwner, true);
  assert.equal(tomorrowActive.assignedToMe, true);
  assert.equal(tomorrowActive.assignedUserId, "u2");

  const listBeforeDemote = await listSchedules(db, editor, undefined, at(11.5));
  const listedActive = listBeforeDemote.find((s) => s.id === sched.id);
  assert.ok(listedActive);
  assert.equal(listedActive.assignedToOwner, true);
  assert.equal(listedActive.assignedToMe, true);
  assert.equal(listedActive.assigneeUserId, "u2");

  await updateMemberRole(db, owner, "p1", "u2", { role: "viewer" }, at(12));

  const calDemoted = await scheduleCalendar(db, editor, { month: "2026-06" }, at(12.5));
  const tomorrowEntry = (calDemoted.days["2026-06-11"] ?? []).find((e) => e.scheduleId === sched.id);
  assert.ok(tomorrowEntry);
  assert.equal(tomorrowEntry.assignedToOwner, false);
  assert.equal(tomorrowEntry.assignedToMe, false);
  assert.equal(tomorrowEntry.assignedUserId, null);

  const listDemoted = await listSchedules(db, editor, undefined, at(12.5));
  const listed = listDemoted.find((s) => s.id === sched.id);
  assert.ok(listed);
  assert.equal(listed.assignedToMe, false);
  assert.equal(listed.assignedToOwner, false);
  assert.equal(listed.assigneeUserId, null);

  // 3. 無効化済み AI を指す予定の planned エントリには agentName を出さない
  const aiSched = await manageSchedule(
    db,
    owner,
    {
      title: "AI定期",
      agentId: "a1",
      brief,
      time_zone: "Asia/Tokyo",
      rule: { frequency: "daily", hour: 15, minute: 0 },
    },
    at(1),
  );
  sqlite.prepare("UPDATE agent SET disabled_at = ? WHERE id = 'a1'").run(at(12).getTime());
  const calDisabledAi = await scheduleCalendar(db, owner, { month: "2026-06" }, at(12.5));
  const tomorrowAi = (calDisabledAi.days["2026-06-11"] ?? []).find((e) => e.scheduleId === aiSched.id);
  assert.ok(tomorrowAi);
  assert.equal(tomorrowAi.agentName, null);
});

test("共有プロジェクトの定期予定 summary は workflow.depends_on の非公開タスク ID を秘匿する", async (t) => {
  const { db } = setupDb(t);
  const owner = { boardId: "b1", userId: "u1" };
  const editor = { boardId: "b2", userId: "u2" };
  const ai1 = { boardId: "b1", agentId: "a1" };
  const ai2 = { boardId: "b2", agentId: "a2" };
  const brief = { goal: "目的", work: "作業", done: "完了" };
  const now = new Date(dayStart("2026-06-12") + 1 * HOUR);

  const privTask = await writeTask(db, ai1, { title: "非公開先行", projectId: "p_priv" });
  const pubTask = await writeTask(db, ai1, { title: "共有先行", projectId: "p1" });

  const created = await manageSchedule(
    db,
    owner,
    {
      title: "依存付き共有予定",
      project_id: "p1",
      agentId: "a1",
      brief,
      time_zone: "Asia/Tokyo",
      rule: { frequency: "daily", hour: 9, minute: 0 },
      workflow: { overlap: "parallel", depends_on: [privTask.id, pubTask.id], steps: [] },
    },
    now,
  );
  // 所有者自身には両方見える
  assert.deepEqual(created.workflow?.depends_on, [privTask.id, pubTask.id]);

  // 共有メンバー（人・AI）には同一プロジェクトの pubTask のみ見え、privTask は秘匿される
  const editorList = await listSchedules(db, editor, undefined, now);
  const editorItem = editorList.find((s) => s.id === created.id);
  assert.ok(editorItem);
  assert.deepEqual(editorItem.workflow?.depends_on, [pubTask.id]);

  const ai2List = await listSchedules(db, ai2, undefined, now);
  const ai2Item = ai2List.find((s) => s.id === created.id);
  assert.ok(ai2Item);
  assert.deepEqual(ai2Item.workflow?.depends_on, [pubTask.id]);

  // 共有編集者がタイトル更新しても返却値から privTask が漏れない（manageSchedule 経由）
  const updatedByEditor = await manageSchedule(
    db,
    editor,
    { schedule_id: created.id, version: created.version, title: "依存付き共有予定・改", agentId: "a2" },
    new Date(now.getTime() + 60_000),
  );
  assert.deepEqual(updatedByEditor.workflow?.depends_on, [pubTask.id]);

  // 担当となった共有 AI が saveSchedule で直接更新しても返却値から privTask が漏れず、別プロジェクト移動は 403 拒否される
  const updatedByAi2 = await saveSchedule(
    db,
    ai2,
    { schedule_id: created.id, version: updatedByEditor.version, title: "依存付き共有予定・AI改" },
    new Date(now.getTime() + 120_000),
  );
  assert.deepEqual(updatedByAi2.workflow?.depends_on, [pubTask.id]);
  await assert.rejects(
    saveSchedule(
      db,
      ai2,
      { schedule_id: created.id, version: updatedByAi2.version, project_id: "p_priv" },
      new Date(now.getTime() + 180_000),
    ),
    { status: 403 },
  );
});

test("sweepDateStatus は不正日付を拒否し、JST 日付境界の 60 秒以内の時計ズレを許容しつつ超過は拒否する", () => {
  // 2026-06-09 23:59:30 JST (2026-06-10 00:00:00 JST の 30 秒前)
  const beforeMidnight30s = new Date(dayStart("2026-06-10") - 30_000);
  assert.equal(jstDate(beforeMidnight30s), "2026-06-09");
  let skewed: ReturnType<typeof sweepDateStatus> | undefined;
  assert.doesNotThrow(() => {
    skewed = sweepDateStatus("2026-06-10", beforeMidnight30s);
  });
  assert.deepEqual(skewed, {
    date: "2026-06-10",
    today: true,
  });
  assert.deepEqual(sweepDateStatus("2026-06-09", beforeMidnight30s), {
    date: "2026-06-09",
    today: true,
  });
  assert.deepEqual(sweepDateStatus("2026-06-08", beforeMidnight30s), {
    date: "2026-06-08",
    today: false,
  });

  // 61 秒以上未来の日付は拒否
  const beforeMidnight61s = new Date(dayStart("2026-06-10") - 61_000);
  assert.throws(() => sweepDateStatus("2026-06-10", beforeMidnight61s), { status: 400 });

  // 形式不正・存在しない暦日は拒否
  for (const badDate of ["0000-00-00", "2026-02-30", "2026-99-99", "not-a-date"]) {
    assert.throws(() => sweepDateStatus(badDate, beforeMidnight30s), { status: 400 });
  }
});

test("updateProjectPreferences は並行する部分トグルを上書きせず、createEmailInvitation は UNIQUE 制約違反を 409 に変換する", async (t) => {
  const { sqlite, db } = setupDb(t);
  const owner = { boardId: "b1", userId: "u1" };
  const editor = { boardId: "b2", userId: "u2" };
  const now = new Date("2026-06-10T01:00:00Z");

  // 初期行を作成
  await updateProjectPreferences(db, editor, "p1", { showInTodo: true, emailEnabled: true, pushEnabled: true }, now);

  // 1. emailEnabled=false 更新の直前に別リクエストが pushEnabled=false を保存しても、emailEnabled 更新が pushEnabled を true に戻さない
  const origPrepare = sqlite.prepare.bind(sqlite);
  let raced = false;
  sqlite.prepare = ((sqlText: string) => {
    const stmt = origPrepare(sqlText);
    if (!raced && /update [`"]project_member_preference[`"]/i.test(sqlText)) {
      raced = true;
      origPrepare(
        "UPDATE project_member_preference SET push_enabled = 0, push_updated_at = ? WHERE project_id = 'p1' AND user_id = 'u2'",
      ).run(now.getTime() + 1000);
    }
    return stmt;
  }) as typeof sqlite.prepare;
  t.after(() => {
    sqlite.prepare = origPrepare;
  });

  const saved = await updateProjectPreferences(
    db,
    editor,
    "p1",
    { emailEnabled: false },
    new Date(now.getTime() + 2000),
  );
  assert.equal(raced, true);
  assert.equal(saved.preferences.emailEnabled, false);
  assert.equal(saved.preferences.pushEnabled, false);

  // 2. createEmailInvitation の並行重複挿入による Drizzle ラップ済み UNIQUE 例外が 500 ではなく 409 になる
  sqlite.prepare = origPrepare;
  let injectedDup = false;
  sqlite.prepare = ((sqlText: string) => {
    const stmt = origPrepare(sqlText);
    if (!injectedDup && /insert into [`"]project_invitation[`"]/i.test(sqlText)) {
      injectedDup = true;
      origPrepare(
        "INSERT INTO project_invitation(id,project_id,board_id,email,role,token_hash,invited_by,created_at,expires_at) VALUES ('dup-race','p1','b1','u3@example.test','editor',?,'u1',1,9999999999999)",
      ).run("a".repeat(64));
    }
    return stmt;
  }) as typeof sqlite.prepare;

  await assert.rejects(
    createEmailInvitation(
      db,
      owner,
      "p1",
      { email: "u3@example.test", role: "editor" },
      { origin: "https://taka.example.test", now },
    ),
    (err: unknown) => err instanceof TaskError && err.status === 409,
  );
  assert.equal(injectedDup, true);
});
