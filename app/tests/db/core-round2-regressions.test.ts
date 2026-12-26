import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { drizzle, type AsyncRemoteCallback } from "drizzle-orm/sqlite-proxy";
import { migrateDomain } from "../../scripts/domain.ts";
import {
  deleteAttachment,
  saveAttachment,
  shareAttachment,
} from "../../src/server/attachments/service.ts";
import type { AttachmentBucket } from "../../src/server/attachments/storage.ts";
import type { TaskDatabase } from "../../src/server/db/queries.ts";
import { deliverPending } from "../../src/server/notifications/delivery.ts";
import { setPreference } from "../../src/server/notifications/preferences.ts";
import { configurePush, deliverPush } from "../../src/server/notifications/push.ts";
import { boardPlanOverview } from "../../src/server/plans/service.ts";
import { HOUR, dayStart } from "../../src/server/schedules/clock.ts";
import {
  manageSchedule,
  scheduleCalendar,
} from "../../src/server/schedules/service.ts";
import { changeWork, decideWork, proposeWork } from "../../src/server/tasks/collaboration.ts";
import { saveProject } from "../../src/server/tasks/projects.ts";
import {
  acceptInviteToken,
  createInviteLink,
  updateProjectPreferences,
} from "../../src/server/tasks/sharing.ts";
import {
  assignTask,
  boardSnapshot,
  completeOwnTask,
  listTasks,
  pendingTodoBadgeCount,
  recordEvent,
  saveRequest,
  searchHistory,
  writeTask,
} from "../../src/server/tasks/service.ts";

const day = "2027-02-10";
const start = dayStart(day);
const at = (hours: number) => new Date(start + hours * HOUR);
const brief = { goal: "目的", work: "作業", done: "完了" };

// Minimal valid 1x1 PNG (68 bytes)
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

function memoryBucket(): AttachmentBucket {
  const store = new Map<string, Uint8Array>();
  return {
    async put(key, data) {
      store.set(key, new Uint8Array(data));
    },
    async get(key) {
      const bytes = store.get(key);
      if (!bytes) return null;
      return { arrayBuffer: async () => bytes.slice().buffer };
    },
    async delete(key) {
      store.delete(key);
    },
  };
}

function instrumentedDatabase(
  sqlite: DatabaseSync,
  hooks: {
    maxParams?: number;
    onBeforeQuery?: (sql: string, params: unknown[]) => void;
    onBeforeBatch?: (sqls: string[]) => void;
  } = {},
): TaskDatabase {
  function execute([sqlText, params, method]: Parameters<AsyncRemoteCallback>) {
    if (hooks.maxParams !== undefined && params.length > hooks.maxParams) {
      throw new Error(
        `D1 bind limit exceeded (${params.length} > ${hooks.maxParams}): ${sqlText.slice(0, 140)}`,
      );
    }
    const statement = sqlite.prepare(sqlText);
    if (method === "run") {
      statement.run(...(params as never[]));
      return { rows: [] };
    }
    statement.setReturnArrays(true);
    if (method === "get") {
      return { rows: statement.get(...(params as never[])) as unknown as unknown[] };
    }
    return { rows: statement.all(...(params as never[])) };
  }
  return drizzle(
    async (...args) => {
      hooks.onBeforeQuery?.(args[0], args[1]);
      return execute(args);
    },
    async (queries) => {
      hooks.onBeforeBatch?.(queries.map((q) => q.sql));
      sqlite.exec("BEGIN IMMEDIATE");
      try {
        const results = queries.map(({ sql, params, method }) =>
          execute([sql, params, method]),
        );
        sqlite.exec("COMMIT");
        return results;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  );
}

function fixture(t: TestContext, planTier: "free" | "pro" | "premium" = "premium") {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec(
    `CREATE TABLE session(userId TEXT);
     CREATE TABLE user(id TEXT PRIMARY KEY, email TEXT, name TEXT, emailVerified INTEGER DEFAULT 1);
     INSERT INTO user VALUES
       ('u', 'u@example.test', '所有者U', 1),
       ('v', 'v@example.test', 'メンバーV', 1);`,
  );
  migrateDomain(sqlite);
  sqlite.exec(
    `INSERT INTO board VALUES ('b','u',0),('other','v',0);
     INSERT INTO board_plan(board_id,plan_id,tier,updated_at) VALUES
       ('b','${planTier === "free" ? "free" : "pro"}','${planTier}',0),
       ('other','pro','premium',0);
     INSERT INTO legal_acceptance(user_id,kind,version,accepted_at)
       SELECT u.id, d.kind, max(d.version), 123 FROM user u CROSS JOIN legal_document d GROUP BY u.id, d.kind;
     INSERT INTO agent(id,board_id,name,created_at,disabled_at) VALUES
       ('a1','b','AI-1',0,NULL),
       ('a2','b','AI-2',0,NULL),
       ('va1','other','MemberAI',0,NULL);`,
  );
  const hooks: {
    maxParams?: number;
    onBeforeQuery?: (sql: string, params: unknown[]) => void;
    onBeforeBatch?: (sqls: string[]) => void;
  } = {};
  const db = instrumentedDatabase(sqlite, hooks);
  const owner = { boardId: "b", userId: "u" } as const;
  const member = { boardId: "other", userId: "v" } as const;
  const agent1 = { boardId: "b", agentId: "a1" } as const;
  const memberAgent = { boardId: "other", agentId: "va1" } as const;
  return { sqlite, db, hooks, owner, member, agent1, memberAgent };
}

async function setupSharedProject(
  db: TaskDatabase,
  owner: { boardId: string; userId: string },
  member: { boardId: string; userId: string },
  name = "共有P1",
) {
  const p = await saveProject(db, owner, { name, color: "#205bda" });
  const link = await createInviteLink(
    db,
    owner,
    p.id,
    { role: "editor", expiresInDays: 7, maxUses: 1 },
    { origin: "https://taka.example.org", now: at(9) },
  );
  const token = link.url.split("/invite/")[1]!;
  await acceptInviteToken(
    db,
    member,
    { token },
    { email: "v@example.test", emailVerified: true },
    at(9),
  );
  return p;
}

test("1. 直列定期予定は parallel→serial 二段階・一時停止経由・単発人担当上書きのすべてで AI 切替 409 拒否する", async (t) => {
  const { db, owner } = fixture(t);

  // (a) 2段階バイパス: owner serial -> owner完了 -> agent parallel -> agent serial (409 必須)
  const s1 = await manageSchedule(
    db,
    owner,
    {
      title: "二段階直列",
      brief,
      assignee: "owner",
      time_zone: "Asia/Tokyo",
      rule: { frequency: "daily", hour: 9, minute: 0 },
      workflow: { overlap: "serial", depends_on: [], steps: [] },
    },
    at(8),
  );
  const list1 = await listTasks(db, owner, new URLSearchParams(), undefined, false, at(10));
  const occ1 = list1.find((x) => x.scheduleId === s1.id)!;
  assert.ok(occ1);
  await completeOwnTask(db, owner, occ1.id, { assignmentVersion: occ1.assignmentVersion, message: "完了" });

  // parallel への切替はデッドロックしないため許可される
  const s1Parallel = await manageSchedule(
    db,
    owner,
    {
      schedule_id: s1.id,
      version: s1.version,
      assignee: "agent",
      agentId: "a1",
      workflow: { overlap: "parallel", depends_on: [], steps: [] },
    },
    at(10.5),
  );
  // その直後に serial へ戻すと過去の owner 完了回で永久デッドロックするため 409 必須
  await assert.rejects(
    manageSchedule(
      db,
      owner,
      {
        schedule_id: s1.id,
        version: s1Parallel.version,
        workflow: { overlap: "serial", depends_on: [], steps: [] },
      },
      at(11),
    ),
    { status: 409 },
  );

  // (b) 一時停止バイパス: owner serial -> owner完了 -> 一時停止 -> agent serial に編集して再開 (409 必須)
  const s2 = await manageSchedule(
    db,
    owner,
    {
      title: "一時停止直列",
      brief,
      assignee: "owner",
      time_zone: "Asia/Tokyo",
      rule: { frequency: "daily", hour: 9, minute: 0 },
      workflow: { overlap: "serial", depends_on: [], steps: [] },
    },
    at(8),
  );
  const list2 = await listTasks(db, owner, new URLSearchParams(), undefined, false, at(10));
  const occ2 = list2.find((x) => x.scheduleId === s2.id)!;
  await completeOwnTask(db, owner, occ2.id, { assignmentVersion: occ2.assignmentVersion, message: "完了" });
  const s2Paused = await manageSchedule(
    db,
    owner,
    { schedule_id: s2.id, version: s2.version, enabled: false },
    at(10.5),
  );
  const s2EditedPaused = await manageSchedule(
    db,
    owner,
    {
      schedule_id: s2.id,
      version: s2Paused.version,
      assignee: "agent",
      agentId: "a1",
      enabled: false,
      workflow: { overlap: "serial", depends_on: [], steps: [] },
    },
    at(10.6),
  );
  await assert.rejects(
    manageSchedule(
      db,
      owner,
      { schedule_id: s2.id, version: s2EditedPaused.version, enabled: true },
      at(11),
    ),
    { status: 409 },
  );

  // (c) 単発人担当上書き: agent parallel で1回だけ人担当にして完了 -> agent serial へ切替 (409 必須)
  const s3 = await manageSchedule(
    db,
    owner,
    {
      title: "単発上書き直列",
      brief,
      assignee: "agent",
      agentId: "a1",
      time_zone: "Asia/Tokyo",
      rule: { frequency: "daily", hour: 9, minute: 0 },
      workflow: { overlap: "parallel", depends_on: [], steps: [] },
    },
    at(8),
  );
  const list3 = await listTasks(db, owner, new URLSearchParams(), undefined, false, at(10));
  const occ3 = list3.find((x) => x.scheduleId === s3.id)!;
  const assigned3 = await assignTask(db, owner, occ3.id, {
    assignmentVersion: occ3.assignmentVersion,
    assignedToOwner: true,
  });
  await completeOwnTask(db, owner, occ3.id, {
    assignmentVersion: assigned3.assignmentVersion,
    message: "人が先に完了",
  });
  await assert.rejects(
    manageSchedule(
      db,
      owner,
      {
        schedule_id: s3.id,
        version: s3.version,
        workflow: { overlap: "serial", depends_on: [], steps: [] },
      },
      at(11),
    ),
    { status: 409 },
  );
});

test("2. 月間定期タスク上限は一時停止→別定期作成→再開で過去枠・未来枠のどちらも超過できない", async (t) => {
  // 2a. 過去の未着手枠が task_candidate として復活して月間上限 10 を超過するバイパスを 429 で拒否
  {
    const { db, owner } = fixture(t, "free");
    const s1 = await manageSchedule(
      db,
      owner,
      {
        title: "毎時A",
        brief,
        assignee: "agent",
        agentId: "a1",
        time_zone: "Asia/Tokyo",
        rule: { frequency: "hourly", minute: 0 },
      },
      at(6),
    );
    const beforePause = await boardPlanOverview(db, owner.boardId, at(12));
    assert.equal(beforePause.usage.monthlyScheduledTasks, 10);

    const s1Paused = await manageSchedule(
      db,
      owner,
      { schedule_id: s1.id, version: s1.version, enabled: false },
      at(12.5),
    );
    assert.equal((await boardPlanOverview(db, owner.boardId, at(12.6))).usage.monthlyScheduledTasks, 0);

    await manageSchedule(
      db,
      owner,
      {
        title: "毎時B",
        brief,
        assignee: "agent",
        agentId: "a1",
        time_zone: "Asia/Tokyo",
        rule: { frequency: "hourly", minute: 30 },
      },
      at(12.6),
    );
    assert.equal((await boardPlanOverview(db, owner.boardId, at(12.7))).usage.monthlyScheduledTasks, 10);

    await assert.rejects(
      manageSchedule(
        db,
        owner,
        { schedule_id: s1.id, version: s1Paused.version, enabled: true },
        at(12.75),
      ),
      { status: 429 },
    );
    assert.equal((await boardPlanOverview(db, owner.boardId, at(12.8))).usage.monthlyScheduledTasks, 10);
  }

  // 2b. 未来枠のみ持つ一時停止予定を再開しても children() の existing 免除で上限 10 を超過しない
  {
    const { db, owner } = fixture(t, "free");
    const s1 = await manageSchedule(
      db,
      owner,
      {
        title: "日次A",
        brief,
        assignee: "agent",
        agentId: "a1",
        time_zone: "Asia/Tokyo",
        rule: { frequency: "daily", hour: 20, minute: 0 },
      },
      at(6),
    );
    assert.equal((await boardPlanOverview(db, owner.boardId, at(6.1))).usage.monthlyScheduledTasks, 1);

    const s1Paused = await manageSchedule(
      db,
      owner,
      { schedule_id: s1.id, version: s1.version, enabled: false },
      at(6.25),
    );
    assert.equal((await boardPlanOverview(db, owner.boardId, at(6.3))).usage.monthlyScheduledTasks, 0);

    await manageSchedule(
      db,
      owner,
      {
        title: "毎時フル",
        brief,
        assignee: "agent",
        agentId: "a1",
        time_zone: "Asia/Tokyo",
        rule: { frequency: "hourly", minute: 0 },
      },
      at(6.3),
    );
    assert.equal((await boardPlanOverview(db, owner.boardId, at(6.4))).usage.monthlyScheduledTasks, 10);

    await manageSchedule(
      db,
      owner,
      { schedule_id: s1.id, version: s1Paused.version, enabled: true },
      at(6.75),
    );
    assert.equal((await boardPlanOverview(db, owner.boardId, at(6.8))).usage.monthlyScheduledTasks, 10);
  }
});

test("3. 共有添付の share/delete/save は書込直前の他プロジェクト移動 TOCTOU を遮断する", async (t) => {
  const { sqlite, db, hooks, owner, member } = fixture(t);
  const bucket = memoryBucket();
  const p1 = await setupSharedProject(db, owner, member, "共有P1");
  const p2 = await saveProject(db, owner, { name: "非公開P2", color: "#228b22" });

  // (a) shareAttachment TOCTOU
  const req1 = await saveRequest(db, owner, { title: "添付共有レース", projectId: p1.id, requestId: randomUUID() });
  const att1 = await saveAttachment(
    db,
    owner,
    req1.id,
    new Request("https://taka.example.org/upload", {
      method: "POST",
      headers: { "content-type": "image/png", "x-attachment-name": "a.png" },
      body: TINY_PNG,
    }),
    bucket,
  );
  let moved1 = false;
  hooks.onBeforeQuery = (sqlText) => {
    if (!moved1 && /UPDATE\s+"task_attachment"/i.test(sqlText)) {
      moved1 = true;
      sqlite.prepare("UPDATE task SET project_id = ? WHERE id = ?").run(p2.id, req1.id);
    }
  };
  await assert.rejects(shareAttachment(db, member, req1.id, att1.id, true), { status: 404 });
  hooks.onBeforeQuery = undefined;
  const att1After = sqlite.prepare("SELECT shared FROM task_attachment WHERE id = ?").get(att1.id) as { shared: number };
  assert.equal(att1After.shared, 0);

  // (b) deleteAttachment TOCTOU
  const req2 = await saveRequest(db, owner, { title: "添付削除レース", projectId: p1.id, requestId: randomUUID() });
  const att2 = await saveAttachment(
    db,
    owner,
    req2.id,
    new Request("https://taka.example.org/upload", {
      method: "POST",
      headers: { "content-type": "image/png", "x-attachment-name": "b.png" },
      body: TINY_PNG,
    }),
    bucket,
  );
  let moved2 = false;
  hooks.onBeforeBatch = (sqls) => {
    if (!moved2 && sqls.some((s) => /DELETE\s+FROM\s+"task_attachment"/i.test(s))) {
      moved2 = true;
      sqlite.prepare("UPDATE task SET project_id = ? WHERE id = ?").run(p2.id, req2.id);
    }
  };
  await assert.rejects(deleteAttachment(db, member, req2.id, att2.id, bucket), { status: 404 });
  hooks.onBeforeBatch = undefined;
  const att2Still = sqlite.prepare("SELECT id FROM task_attachment WHERE id = ?").get(att2.id);
  assert.ok(att2Still);

  // (c) saveAttachment TOCTOU
  const req3 = await saveRequest(db, owner, { title: "添付追加レース", projectId: p1.id, requestId: randomUUID() });
  let moved3 = false;
  hooks.onBeforeQuery = (sqlText) => {
    if (!moved3 && /INSERT\s+INTO\s+"task_attachment"/i.test(sqlText)) {
      moved3 = true;
      sqlite.prepare("UPDATE task SET project_id = ? WHERE id = ?").run(p2.id, req3.id);
    }
  };
  await assert.rejects(
    saveAttachment(
      db,
      member,
      req3.id,
      new Request("https://taka.example.org/upload", {
        method: "POST",
        headers: { "content-type": "image/png", "x-attachment-name": "c.png" },
        body: TINY_PNG,
      }),
      bucket,
    ),
    { status: 404 },
  );
  hooks.onBeforeQuery = undefined;
  const att3Count = sqlite.prepare("SELECT count(*) AS n FROM task_attachment WHERE task_id = ?").get(req3.id) as { n: number };
  assert.equal(att3Count.n, 0);
});

test("4. decideWork と所有者の changeWork(プロキシ引継) は書込直前の他プロジェクト移動 TOCTOU を遮断する", async (t) => {
  const { sqlite, db, hooks, owner, member, agent1, memberAgent } = fixture(t);
  const p1 = await setupSharedProject(db, owner, member, "共有P1");
  const p2 = await saveProject(db, owner, { name: "非公開P2", color: "#228b22" });

  // プロキシ行を発行するため、共有プロジェクト経由で memberAgent に writeTask させる
  const seed = await writeTask(db, memberAgent, { title: "プロキシ生成", projectId: p1.id });
  const proxyRow = sqlite
    .prepare("SELECT id FROM agent WHERE board_id = 'b' AND source_agent_id = 'va1' AND proxy_project_id = ?")
    .get(p1.id) as { id: string };
  assert.ok(proxyRow?.id && seed.id);

  // (a) decideWork: P1 のタスクに対する proxyRow への引継提案を、承認バッチ直前にタスクを P2 へ移動 -> 409 必須
  const t1 = await writeTask(db, agent1, { title: "decideWorkレース", projectId: p1.id });
  await recordEvent(db, agent1, t1.id, "claim", { assignedOnly: false });
  const prop = await proposeWork(db, agent1, t1.id, {
    version: 1,
    targetId: proxyRow.id,
    reason: "引継希望",
  });
  let movedDecide = false;
  hooks.onBeforeBatch = (sqls) => {
    if (!movedDecide && sqls.some((s) => /UPDATE\s+"work_proposal"/i.test(s))) {
      movedDecide = true;
      sqlite.prepare("UPDATE task SET project_id = ? WHERE id = ?").run(p2.id, t1.id);
    }
  };
  await assert.rejects(
    decideWork(db, owner, t1.id, prop.id, { version: 1, decision: "approve" }),
    { status: 409 },
  );
  hooks.onBeforeBatch = undefined;
  const propAfter = sqlite.prepare("SELECT decision FROM work_proposal WHERE id = ?").get(prop.id) as { decision: string | null };
  assert.equal(propAfter.decision, null);

  // (b) changeWork: 所有者が P1 のタスクを proxyRow へ引き継ぐ直前にタスクを P2 へ移動 -> 409 必須
  const t2 = await writeTask(db, agent1, { title: "changeWorkレース", projectId: p1.id });
  await recordEvent(db, agent1, t2.id, "claim", { assignedOnly: false });
  let movedChange = false;
  hooks.onBeforeBatch = (sqls) => {
    if (!movedChange && sqls.some((s) => /INSERT\s+INTO\s+"work_change"/i.test(s))) {
      movedChange = true;
      sqlite.prepare("UPDATE task SET project_id = ? WHERE id = ?").run(p2.id, t2.id);
    }
  };
  await assert.rejects(
    changeWork(db, owner, t2.id, {
      version: 1,
      kind: "handoff",
      targetId: proxyRow.id,
      note: "引き継ぎ",
    }),
    { status: 409 },
  );
  hooks.onBeforeBatch = undefined;
  const wcCount = sqlite.prepare("SELECT count(*) AS n FROM work_change WHERE task_id = ?").get(t2.id) as { n: number };
  assert.equal(wcCount.n, 0);
});

test("5. recordEvent のミュート済み Push 復元は直前の別質問 Push 更新・並行ミュート切替を上書き破壊しない", async (t) => {
  const { sqlite, db, hooks, owner, agent1 } = fixture(t);
  const pMuted = await saveProject(db, owner, { name: "ミュートP", color: "#205bda" });
  const pActive = await saveProject(db, owner, { name: "通知P", color: "#228b22" });

  const secret = JSON.stringify(
    generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ format: "jwk" }),
  );
  const endpoint = "https://fcm.googleapis.com/fcm/send/owner-device-1";
  await configurePush(db, owner, secret, { endpoint, enabled: true });

  // まず通知P で質問 Q1 を発生させて push_subscription に Q1 を積む
  const tActive = await writeTask(db, agent1, { title: "通知タスク", projectId: pActive.id });
  await recordEvent(db, agent1, tActive.id, "claim", { assignedOnly: false });
  const q1 = await recordEvent(db, agent1, tActive.id, "questions", { version: 1, message: "質問1" });
  const q1Id = q1.latestEventId!;

  // ミュートP をミュート設定にする
  await updateProjectPreferences(db, owner, pMuted.id, { pushEnabled: false });
  const tMuted = await writeTask(db, agent1, { title: "ミュートタスク", projectId: pMuted.id });
  await recordEvent(db, agent1, tMuted.id, "claim", { assignedOnly: false });

  // Race A: restoreMutedPush の事前読取で Q1 を観測した直後、db.batch 直前に Q2 が push_subscription を更新
  const tActive2 = await writeTask(db, agent1, { title: "通知タスク2", projectId: pActive.id });
  await recordEvent(db, agent1, tActive2.id, "claim", { assignedOnly: false });
  const q2 = await recordEvent(db, agent1, tActive2.id, "questions", { version: 1, message: "質問2" });
  const q2Id = q2.latestEventId!;
  // まず Q1 に戻しておき、batch 直前で Q2 に更新されるレースを再現
  sqlite.prepare("UPDATE push_subscription SET event_id = ?, next_at = 1111111111111, attempts = 0 WHERE endpoint = ?").run(q1Id, endpoint);
  let racedA = false;
  hooks.onBeforeBatch = (sqls) => {
    if (!racedA && sqls.some((s) => /INSERT\s+INTO\s+"task_event"/i.test(s))) {
      racedA = true;
      sqlite
        .prepare("UPDATE push_subscription SET event_id = ?, next_at = 9999999999999, attempts = 0 WHERE endpoint = ?")
        .run(q2Id, endpoint);
    }
  };
  await assert.doesNotReject(
    recordEvent(db, agent1, tMuted.id, "questions", { version: 1, message: "ミュート中の質問" }),
  );
  hooks.onBeforeBatch = undefined;
  assert.equal(racedA, true);
  const subAfterA = sqlite
    .prepare("SELECT event_id, next_at FROM push_subscription WHERE endpoint = ?")
    .get(endpoint) as { event_id: string | null; next_at: number | null };
  assert.equal(subAfterA.event_id, q2Id);
  assert.equal(subAfterA.next_at, 9999999999999);
  assert.notEqual(subAfterA.event_id, q1Id);

  // Race B: 事前読取時は未ミュートだったが、INSERT 直前に所有者がプロジェクトをミュートした場合も既存 Push を破壊しない
  await updateProjectPreferences(db, owner, pMuted.id, { pushEnabled: true });
  await recordEvent(db, owner, tMuted.id, "replies", {
    version: 2,
    questionId: (sqlite.prepare("SELECT latest_event_id FROM task_state WHERE task_id = ?").get(tMuted.id) as { latest_event_id: string }).latest_event_id,
    message: "返信",
  });
  await recordEvent(db, agent1, tMuted.id, "resume", { version: 3, message: "再開" });
  let racedB = false;
  hooks.onBeforeQuery = (sqlText) => {
    if (!racedB && /INSERT\s+INTO\s+"task_event"/i.test(sqlText)) {
      racedB = true;
      sqlite
        .prepare("UPDATE project_member_preference SET push_enabled = 0, push_updated_at = ? WHERE project_id = ? AND user_id = ?")
        .run(Date.now(), pMuted.id, owner.userId);
    }
  };
  await assert.doesNotReject(
    recordEvent(db, agent1, tMuted.id, "questions", { version: 4, message: "並行ミュート時の質問" }),
  );
  hooks.onBeforeQuery = undefined;
  assert.equal(racedB, true);
  const subAfterB = sqlite
    .prepare("SELECT event_id, next_at FROM push_subscription WHERE endpoint = ?")
    .get(endpoint) as { event_id: string | null; next_at: number | null };
  assert.equal(subAfterB.event_id, q2Id);
  assert.equal(subAfterB.next_at, 9999999999999);
});

test("6. 105 件の定期予定・40 件の共有プロジェクトでも D1 の 100 バインド変数上限を超えない", async (t) => {
  const { sqlite, db, hooks, owner, member } = fixture(t);

  // (a) 105 件の定期予定を 1 ボードに作成し、maxParams=100 下で scheduleCalendar が成功すること
  for (let i = 0; i < 105; i += 1) {
    const sid = `sched-${i}`;
    sqlite
      .prepare("INSERT INTO schedule(id, board_id, created_by, created_at) VALUES (?, 'b', 'a1', ?)")
      .run(sid, start);
    sqlite
      .prepare(
        `INSERT INTO schedule_revision(
          schedule_id, effective_at, board_id, changed_by, owner_edited,
          assignee_kind, assignee_agent_id, assignee_user_id, project_id, enabled,
          title, description, time_zone, frequency, minute, hour
        ) VALUES (?, ?, 'b', 'a1', 1, 'agent', 'a1', NULL, NULL, 1, ?, 'desc', 'Asia/Tokyo', 'daily', ?, 9)`,
      )
      .run(sid, start, `定期${i}`, i % 60);
  }

  hooks.maxParams = 100;
  let cal1: Awaited<ReturnType<typeof scheduleCalendar>> | undefined;
  await assert.doesNotReject(async () => {
    cal1 = await scheduleCalendar(db, owner, { month: "2027-02" }, at(10));
  });
  assert.ok(cal1?.days && typeof cal1.days === "object");
  hooks.maxParams = undefined;

  // (b) 40 オーナーボード × 40 共有プロジェクトに member が参加した状態で全一覧/スナップショット/検索/件数が 100 変数以内で成功
  for (let i = 0; i < 40; i += 1) {
    const uid = `sh-u-${i}`;
    const bid = `sh-b-${i}`;
    const pid = `sh-p-${i}`;
    sqlite.prepare("INSERT INTO user VALUES (?, ?, ?, 1)").run(uid, `${uid}@example.test`, `共有主${i}`);
    sqlite.prepare("INSERT INTO board VALUES (?, ?, 0)").run(bid, uid);
    sqlite.prepare("INSERT INTO project(id, board_id, name, color, created_at) VALUES (?, ?, ?, '#205bda', 0)").run(pid, bid, `共有案件${i}`);
    sqlite
      .prepare("INSERT INTO project_member(project_id, board_id, user_id, role, joined_at, updated_at) VALUES (?, ?, 'v', 'admin', 0, 0)")
      .run(pid, bid);
    const tid = `sh-t-${i}`;
    sqlite
      .prepare("INSERT INTO task(id, board_id, project_id, title, description, request_id, request_updated_at, created_at) VALUES (?, ?, ?, ?, '本文', ?, ?, ?)")
      .run(tid, bid, pid, `共有タスク${i}`, `req-${i}`, start, start);
  }

  hooks.maxParams = 100;
  let snap: Awaited<ReturnType<typeof boardSnapshot>> | undefined;
  let badge: number | undefined;
  let hits: string[] | undefined;
  let listed: Awaited<ReturnType<typeof listTasks>> | undefined;
  let cal2: Awaited<ReturnType<typeof scheduleCalendar>> | undefined;
  await assert.doesNotReject(async () => {
    snap = await boardSnapshot(db, member, at(10));
    badge = await pendingTodoBadgeCount(db, member, at(10));
    hits = await searchHistory(db, member, { q: "テスト" });
    listed = await listTasks(db, member, new URLSearchParams(), undefined, false, at(10));
    cal2 = await scheduleCalendar(db, member, { month: "2027-02" }, at(10));
  });
  assert.ok(snap && snap.projects.length >= 40);
  assert.equal(typeof badge, "number");
  assert.ok(Array.isArray(hits));
  assert.ok(listed && listed.length >= 40);
  assert.ok(cal2?.days && typeof cal2.days === "object");
  hooks.maxParams = undefined;
});

test("7. 所有者メール配信はトピック再有効化より前に起きたイベント・お知らせを再送しない", async (t) => {
  const { sqlite, db, owner, agent1 } = fixture(t);

  // (a) completion トピックを T1 で発生させる
  const req = await writeTask(db, agent1, { title: "完了メール再送防止" });
  await recordEvent(db, agent1, req.id, "claim", { assignedOnly: false }, undefined, at(10));
  await recordEvent(db, agent1, req.id, "complete", { version: 1, message: "完了" }, undefined, at(10.1));

  // 作成された task_event.occurred_at より後の時刻に所有者が completion を OFF -> ON へ切り替える
  const ev = sqlite
    .prepare("SELECT occurred_at FROM task_event WHERE task_id = ? AND kind = 'complete'")
    .get(req.id) as { occurred_at: number };
  await setPreference(db, owner, { topic: "completion", enabled: false }, ev.occurred_at + 1000);
  await setPreference(db, owner, { topic: "completion", enabled: true }, ev.occurred_at + 2000);

  // (b) announcement も T1 に公開され、その後 T2(OFF) -> T3(ON) に切替
  sqlite
    .prepare(
      "INSERT INTO announcement(id, author_id, category, title, body, created_at, updated_at, published_at) VALUES ('ann-old', 'u', 'news', '旧お知らせ', '本文', ?, ?, ?)",
    )
    .run(ev.occurred_at, ev.occurred_at, ev.occurred_at);
  await setPreference(db, owner, { topic: "announcement", enabled: false }, ev.occurred_at + 1000);
  await setPreference(db, owner, { topic: "announcement", enabled: true }, ev.occurred_at + 2000);

  const sentMails: Array<{ to: string; subject: string }> = [];
  await deliverPending(db, {
    origin: "https://taka.example.org",
    authSchema: "local",
    now: () => ev.occurred_at + 5000,
    send: async (mail) => {
      sentMails.push({ to: mail.to, subject: mail.subject });
    },
  });
  assert.equal(sentMails.filter((m) => m.to === "u@example.test").length, 0);
});

test("8. deliverNotices はスヌーズ中や他ワーカー獲得済みの通知を counts.skipped に誤計上しない", async (t) => {
  const { sqlite, db, hooks, owner, member, agent1 } = fixture(t);
  const p1 = await setupSharedProject(db, owner, member, "共有Push");

  const secret = JSON.stringify(
    generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ format: "jwk" }),
  );
  const memberEndpoint = "https://fcm.googleapis.com/fcm/send/member-device-1";
  await configurePush(db, member, secret, { endpoint: memberEndpoint, enabled: true });
  sqlite.prepare("UPDATE push_subscription SET registered_at = 0 WHERE endpoint = ?").run(memberEndpoint);

  const req = await writeTask(db, agent1, { title: "共有スヌーズPush", projectId: p1.id });
  await recordEvent(db, agent1, req.id, "claim", { assignedOnly: false }, undefined, at(10));
  const asked = await recordEvent(db, agent1, req.id, "questions", { version: 1, message: "確認してください" }, undefined, at(10.1));
  const qId = asked.latestEventId!;
  const askedAt = (sqlite.prepare("SELECT occurred_at FROM task_event WHERE id = ?").get(qId) as { occurred_at: number }).occurred_at;

  // pendingMemberPush が取得した直後、claimMemberPush の UPDATE 直前にスヌーズを挿入 -> 0 行更新 (next_at 保持) なので skipped は 0 必須
  let snoozed = false;
  hooks.onBeforeQuery = (sqlText) => {
    if (!snoozed && /update\s+"member_push_delivery"\s+set\s+"next_at"\s*=\s*\?,\s*"attempts"/i.test(sqlText)) {
      snoozed = true;
      sqlite
        .prepare("INSERT INTO user_task_snooze(user_id, question_id, until) VALUES ('v', ?, ?)")
        .run(qId, askedAt + 3600_000);
    }
  };
  const counts = await deliverPush(
    db,
    secret,
    "https://taka.example.org",
    async () => new Response(null, { status: 201 }),
    askedAt + 1000,
  );
  hooks.onBeforeQuery = undefined;
  assert.equal(snoozed, true);
  assert.equal(counts.sent, 0);
  assert.equal(counts.skipped, 0);

  // 実際にタスクがキャンセルされて next_at を消したケースは counts.skipped === 1 に計上される
  sqlite.prepare("DELETE FROM user_task_snooze WHERE user_id = 'v' AND question_id = ?").run(qId);
  sqlite.prepare("UPDATE task SET cancelled_at = ? WHERE id = ?").run(askedAt + 2000, req.id);
  const countsCancelled = await deliverPush(
    db,
    secret,
    "https://taka.example.org",
    async () => new Response(null, { status: 201 }),
    askedAt + 3000,
  );
  assert.equal(countsCancelled.sent, 0);
  assert.equal(countsCancelled.skipped, 1);
});
