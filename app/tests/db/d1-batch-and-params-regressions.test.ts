import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { eq } from "drizzle-orm";
import { migrateDomain } from "../../scripts/domain.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import { board } from "../../src/server/db/schema/board.ts";
import { boardPlan } from "../../src/server/db/schema/plan.ts";
import { task } from "../../src/server/db/schema/task.ts";
import { boardPlanLimitSql, ownerPlanQuery } from "../../src/server/plans/service.ts";
import { generateDay, manageSchedule, saveSchedule } from "../../src/server/schedules/service.ts";
import { hydrateAgentSharedProjects, listAgentSharedProjectsQuery } from "../../src/server/tasks/access.ts";
import { saveProject } from "../../src/server/tasks/projects.ts";
import { acceptInviteToken, createInviteLink } from "../../src/server/tasks/sharing.ts";

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const readApp = (rel: string) => readFileSync(join(appDir, rel), "utf8");
const D1_MAX_BIND_PARAMS = 100;

function fixture(t: TestContext, planCode: "free" | "standard" | "pro" | "apex" = "pro") {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec(
    "CREATE TABLE session(userId TEXT); CREATE TABLE user(id TEXT PRIMARY KEY, name TEXT, email TEXT, emailVerified INTEGER DEFAULT 1); INSERT INTO user VALUES('u-owner-a','Owner A','a@example.test',1),('u-member-b','Member B','b@example.test',1)",
  );
  migrateDomain(sqlite);
  const planId = planCode === "free" ? "free" : "pro";
  const tier = planCode === "free" ? "free" : planCode === "standard" ? "pro" : "premium";
  const planTier = planCode === "standard" ? "pro" : planCode === "pro" ? "premium" : planCode;
  sqlite.exec(
    `INSERT INTO board VALUES ('board-a','u-owner-a',0),('board-b','u-member-b',0);
     INSERT INTO board_plan(board_id,plan_id,tier,plan_tier,plan_code,updated_at) VALUES ('board-a','${planId}','${tier}','${planTier}','${planCode}',0),('board-b','pro','premium','premium','pro',0);
     INSERT INTO agent(id,board_id,name,created_at) VALUES('agent-a','board-a','Agent A',0),('agent-b','board-b','Agent B',0)`,
  );
  const db = localDatabase(sqlite);
  const ownerA = { boardId: "board-a", userId: "u-owner-a" };
  const ownerB = { boardId: "board-b", userId: "u-member-b" };
  return { sqlite, db, ownerA, ownerB };
}

function extractTopLevelSelectOutputNames(sqlText: string): string[] {
  const lower = sqlText.toLowerCase();
  const selectIdx = lower.indexOf("select ");
  assert.ok(selectIdx >= 0, `Expected SELECT query: ${sqlText}`);
  let depth = 0;
  let fromIdx = -1;
  for (let i = selectIdx + 7; i < sqlText.length; i++) {
    const ch = sqlText[i];
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    else if (depth === 0 && lower.slice(i, i + 6) === " from ") {
      fromIdx = i;
      break;
    }
  }
  assert.ok(fromIdx > selectIdx, `Expected top-level FROM in: ${sqlText}`);
  const colsChunk = sqlText.slice(selectIdx + 7, fromIdx);
  const cols: string[] = [];
  let cur = "";
  depth = 0;
  for (const ch of colsChunk) {
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    if (ch === "," && depth === 0) {
      cols.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) cols.push(cur.trim());
  return cols.map((col) => {
    const asMatch = col.match(/\bas\s+"?([A-Za-z0-9_]+)"?\s*$/i);
    if (asMatch) return asMatch[1]!;
    const dotMatch = col.match(/\."?([A-Za-z0-9_]+)"?\s*$/);
    if (dotMatch) return dotMatch[1]!;
    return col.replace(/^"|"$/g, "");
  });
}

test("1. listAgentSharedProjectsQuery は D1 db.batch() の列名マップで owner_id 衝突を起こさない", async (t) => {
  const { db, sqlite, ownerA, ownerB } = fixture(t);
  const now = new Date("2026-07-10T00:00:00Z");
  const projA = await saveProject(db, ownerA, { name: "Shared Alpha", color: "#2563eb" });
  const link = await createInviteLink(
    db,
    ownerA,
    projA.id,
    { role: "editor", expiresInDays: 7, maxUses: 1 },
    { origin: "https://taka.example.test", now },
  );
  await acceptInviteToken(
    db,
    ownerB,
    { token: link.url.split("/invite/")[1]! },
    { email: "b@example.test", emailVerified: true },
    now,
  );

  const actorB = { boardId: ownerB.boardId, agentId: "agent-b" };
  const query = listAgentSharedProjectsQuery(db, actorB);
  const compiled = query.toSQL();
  const outputNames = extractTopLevelSelectOutputNames(compiled.sql);
  assert.equal(
    new Set(outputNames).size,
    outputNames.length,
    `Duplicate SQL output column names break D1 db.batch(): ${JSON.stringify(outputNames)}`,
  );

  // Simulate Cloudflare D1 batch() object-keyed row decoding (d1ToRawMapping).
  const stmt = sqlite.prepare(compiled.sql);
  const objRows = stmt.all(...(compiled.params as (string | number | null)[])) as Record<string, unknown>[];
  assert.equal(objRows.length, 1);
  assert.equal(
    Object.keys(objRows[0]!).length,
    outputNames.length,
    `D1 object row lost columns due to duplicate column names: ${JSON.stringify(Object.keys(objRows[0]!))}`,
  );
  const values = Object.values(objRows[0]!);
  assert.equal(values[0], "u-member-b", "Column 0 must stay ownerUserId (Member B), not be overwritten by targetBoard.ownerId");
  assert.equal(values[4], "u-owner-a", "Column 4 must stay targetBoard.ownerId (Owner A)");

  // Also confirm standard Drizzle batch execution + hydration stays intact.
  const [rows] = await db.batch([query]);
  const hydrated = hydrateAgentSharedProjects(rows, "agent-b");
  assert.ok(hydrated);
  assert.equal(hydrated.ownerUserId, "u-member-b");
  assert.equal(hydrated.projects[0]?.ownerId, "u-owner-a");
});

test("2. boardPlanLimitSql は静的プラン定義をインライン化し、1 呼び出しあたり boardId の 1 バインド変数に抑える", async (t) => {
  const { db, ownerA } = fixture(t, "free");

  const limitExpr = boardPlanLimitSql(ownerA.boardId, "monthlyScheduledTasksLimit");
  const compiled = db
    .select({ limit: limitExpr })
    .from(board)
    .where(eq(board.id, ownerA.boardId))
    .toSQL();
  // 1 param in boardPlanLimitSql + 1 param in WHERE board.id = ?
  assert.equal(
    compiled.params.length,
    2,
    `boardPlanLimitSql must bind only boardId (expected 2 total params, got ${compiled.params.length})`,
  );

  const expected: Array<["free" | "standard" | "pro" | "apex", number | null, number | null]> = [
    ["free", 10, 30],
    ["standard", null, 30],
    ["pro", null, 150],
    ["apex", null, 450],
  ];
  for (const [code, wantSched, wantAi] of expected) {
    const legacyTier = code === "free" ? "free" : code === "standard" ? "pro" : "premium";
    const legacyPlanTier = code === "standard" ? "pro" : code === "pro" ? "premium" : code;
    await db
      .insert(boardPlan)
      .values({
        boardId: ownerA.boardId,
        planId: code === "free" ? "free" : "pro",
        tier: legacyTier,
        planTier: legacyPlanTier,
        planCode: code,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: boardPlan.boardId,
        set: {
          planId: code === "free" ? "free" : "pro",
          tier: legacyTier,
          planTier: legacyPlanTier,
          planCode: code,
        },
      });
    const [row] = await db
      .select({
        schedLimit: boardPlanLimitSql(ownerA.boardId, "monthlyScheduledTasksLimit"),
        aiLimit: boardPlanLimitSql(ownerA.boardId, "monthlyAiCallsLimit"),
      })
      .from(board)
      .where(eq(board.id, ownerA.boardId));
    assert.equal(row?.schedLimit ?? null, wantSched, `Tier ${code} must resolve monthlyScheduledTasksLimit=${wantSched}`);
    assert.equal(row?.aiLimit ?? null, wantAi, `Tier ${code} must resolve monthlyAiCallsLimit=${wantAi}`);
  }
  const [planCheck] = await ownerPlanQuery(db, ownerA.userId);
  assert.equal(planCheck?.planCode, "apex");
  assert.equal(planCheck?.planTier, "apex");
});

test("3. メンバー割当の定期タスクに対する generateDay / manageSchedule は全 SQL 文で D1 の 100 パラメータ上限未満を保つ", async (t) => {
  const { db, ownerA, ownerB } = fixture(t);
  const now = new Date("2026-07-10T00:00:00Z");
  const proj = await saveProject(db, ownerA, { name: "Shared Cron", color: "#2563eb" });
  const link = await createInviteLink(
    db,
    ownerA,
    proj.id,
    { role: "editor", expiresInDays: 7, maxUses: 1 },
    { origin: "https://taka.example.test", now },
  );
  await acceptInviteToken(
    db,
    ownerB,
    { token: link.url.split("/invite/")[1]! },
    { email: "b@example.test", emailVerified: true },
    now,
  );

  let maxBatchParams = 0;
  const origBatch = db.batch.bind(db);
  (db as { batch: typeof db.batch }).batch = (async (queries: readonly unknown[]) => {
    for (const q of queries) {
      if (q && typeof (q as { toSQL?: () => { params: unknown[] } }).toSQL === "function") {
        const { params, sql: qSql } = (q as { toSQL: () => { sql: string; params: unknown[] } }).toSQL();
        maxBatchParams = Math.max(maxBatchParams, params.length);
        assert.ok(
          params.length <= D1_MAX_BIND_PARAMS,
          `Statement exceeded D1 100-param limit (${params.length} params): ${qSql.slice(0, 140)}`,
        );
      }
    }
    return origBatch(queries as Parameters<typeof origBatch>[0]);
  }) as unknown as typeof db.batch;

  const created = await manageSchedule(
    db,
    ownerA,
    {
      title: "メンバー担当の毎日定期タスク",
      project_id: proj.id,
      assignee: "owner",
      assigneeUserId: ownerB.userId,
      brief: { goal: "確認", work: "点検", done: "完了" },
      time_zone: "Asia/Tokyo",
      rule: { frequency: "daily", hour: 9, minute: 0 },
    },
    now,
  );
  assert.ok(created.id);

  // Trigger sweeping = true daily cron generation
  const dayRes = await generateDay(db, "2026-07-11", new Date("2026-07-11T00:00:00Z"));
  assert.equal(dayRes.failed, 0);
  assert.ok(maxBatchParams > 0 && maxBatchParams <= D1_MAX_BIND_PARAMS);
});

test("4. 複数月（5 か月以上）にまたがる定期タスク再開は D1 の 100 パラメータ上限を超えず、月次上限超過時は 429 で拒否する", async (t) => {
  const { db, ownerA } = fixture(t, "free");

  let maxParamsSeen = 0;
  const origBatch = db.batch.bind(db);
  (db as { batch: typeof db.batch }).batch = (async (queries: readonly unknown[]) => {
    for (const q of queries) {
      if (q && typeof (q as { toSQL?: () => { params: unknown[] } }).toSQL === "function") {
        const { params, sql: qSql } = (q as { toSQL: () => { sql: string; params: unknown[] } }).toSQL();
        maxParamsSeen = Math.max(maxParamsSeen, params.length);
        assert.ok(
          params.length <= D1_MAX_BIND_PARAMS,
          `Resume batch statement exceeded D1 100-param limit (${params.length} params): ${qSql.slice(0, 140)}`,
        );
      }
    }
    return origBatch(queries as Parameters<typeof origBatch>[0]);
  }) as unknown as typeof db.batch;

  const t0 = new Date("2026-01-05T00:00:00Z");
  const sched = await saveSchedule(
    db,
    { boardId: ownerA.boardId, agentId: "agent-a" },
    {
      title: "月跨ぎ再開テスト",
      brief: { goal: "確認", work: "点検", done: "完了" },
      time_zone: "Asia/Tokyo",
      rule: { frequency: "monthly", day_of_month: 10, hour: 9, minute: 0 },
    },
    t0,
  );

  // Materialize unstarted runs across 5 distinct JST months (Jan..May 2026)
  for (const [jstDay, iso] of [
    ["2026-01-10", "2026-01-10T00:00:00Z"],
    ["2026-02-10", "2026-02-10T00:00:00Z"],
    ["2026-03-10", "2026-03-10T00:00:00Z"],
    ["2026-04-10", "2026-04-10T00:00:00Z"],
    ["2026-05-10", "2026-05-10T00:00:00Z"],
  ] as const) {
    await generateDay(db, jstDay, new Date(iso));
  }

  // Pause the schedule on 2026-06-01
  const paused = await manageSchedule(
    db,
    ownerA,
    { schedule_id: sched.id, version: sched.version, enabled: false },
    new Date("2026-06-01T00:00:00Z"),
  );
  assert.equal(paused.enabled, false);

  // Resume on 2026-06-02 (all 5 past unstarted runs across 5 months are revivable)
  const resumed = await manageSchedule(
    db,
    ownerA,
    { schedule_id: sched.id, version: paused.version, enabled: true },
    new Date("2026-06-02T00:00:00Z"),
  );
  assert.equal(resumed.enabled, true);
  assert.ok(maxParamsSeen <= D1_MAX_BIND_PARAMS);

  // Pause again, fill March 2026 monthly quota to 10 (free tier limit = 10), then resuming must throw 429!
  const paused2 = await manageSchedule(
    db,
    ownerA,
    { schedule_id: sched.id, version: resumed.version, enabled: false },
    new Date("2026-06-03T00:00:00Z"),
  );
  const fillerAt = new Date("2026-03-01T00:00:00Z");
  const filler = await saveSchedule(
    db,
    { boardId: ownerA.boardId, agentId: "agent-a" },
    {
      title: "上限埋め用定期タスク",
      brief: { goal: "g", work: "w", done: "d" },
      time_zone: "Asia/Tokyo",
      rule: { frequency: "monthly", day_of_month: 15, hour: 9, minute: 0 },
    },
    fillerAt,
  );
  for (let i = 0; i < 10; i++) {
    await db.insert(task).values({
      id: `quota-fill-${i}`,
      boardId: ownerA.boardId,
      title: `fill ${i}`,
      description: "fill",
      priority: "normal",
      createdAt: fillerAt,
      cancelledAt: new Date("2026-03-01T01:00:00Z"),
      scheduleId: filler.id,
      revisionAt: fillerAt,
      scheduledAt: new Date(Date.UTC(2026, 2, 2 + i, 1, 0, 0)),
    });
  }
  await assert.rejects(
    () =>
      manageSchedule(
        db,
        ownerA,
        { schedule_id: sched.id, version: paused2.version, enabled: true },
        new Date("2026-06-04T00:00:00Z"),
      ),
    (err: { status?: number }) => err?.status === 429,
    "Resuming when any revivable month would exceed monthlyScheduledTasksLimit must throw 429",
  );
});

test("5. schedule-calendar.js はタブスワイプ（pushState/route()）遷移でもカレンダーを取得し、通常クリック時の hashchange と二重取得しない", () => {
  const src = readApp("public/live/schedule-calendar.js");
  const appJs = readFileSync(resolve(appDir, "../docs/mockups/app.js"), "utf8");
  assert.match(appJs, /takaScheduleCalendar\?\.onRoute\?\./, "docs/mockups/app.js route() must notify takaScheduleCalendar.onRoute");

  const apiCalls: string[] = [];
  const listeners = new Map<string, Array<() => void>>();
  const loc = { hash: "#todo" };
  const makeEl = (id = "") => ({
    id,
    className: "",
    hidden: false,
    innerHTML: "",
    textContent: "",
    dataset: {} as Record<string, string>,
    classList: { add() {}, remove() {}, toggle() {} },
    style: { setProperty() {}, removeProperty() {} },
    children: [] as unknown[],
    setAttribute() {},
    removeAttribute() {},
    toggleAttribute() {},
    addEventListener() {},
    contains: () => false,
    matches: () => false,
    querySelector: (sel: string) => (sel === ":scope > .title" || sel === "#new-plan" ? null : makeEl(sel)),
    querySelectorAll: () => [],
    before() {},
    after() {},
    append() {},
    insertAdjacentHTML() {},
    replaceChildren() {},
    closest: () => null,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 320, height: 480 }),
  });
  const byId: Record<string, ReturnType<typeof makeEl>> = {
    "page-schedules": makeEl("page-schedules"),
    "plans": makeEl("plans"),
    "active": makeEl("active"),
  };
  const win: Record<string, unknown> = {
    addEventListener(type: string, fn: () => void) {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    takaLoading: { scheduleCalendarStage: () => "", scheduleCalendarAgenda: () => "" },
  };
  const doc = {
    activeElement: null,
    body: { hasAttribute: (a: string) => a === "data-authenticated" },
    getElementById: (id: string) => byId[id] ?? null,
    createElement: (tag: string) => makeEl(tag),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
  };

  runInNewContext(src, {
    window: win,
    document: doc,
    location: loc,
    localStorage: {
      getItem: (k: string) => (k === "taka.schedules.view.v1" ? "calendar" : null),
      setItem() {},
    },
    liveBoard: {
      api(path: string) {
        apiCalls.push(path);
        return new Promise(() => {});
      },
      overview: () => ({ today: "2026-07-10", schedules: [], tasks: [] }),
    },
    Intl,
    Date,
    Set,
    Map,
    Math,
    Number,
    String,
    Array,
    Object,
    Promise,
    encodeURIComponent,
  });

  const api = win.takaScheduleCalendar as { onRoute?: (page: string) => void };
  assert.equal(typeof api.onRoute, "function", "takaScheduleCalendar must expose onRoute(page)");
  assert.equal(apiCalls.length, 0, "Startup on #todo must trigger 0 fetches");

  // 1) Mobile tab swipe (history.pushState + route(), NO hashchange) -> must fetch once!
  loc.hash = "#schedules";
  api.onRoute!("schedules");
  assert.equal(apiCalls.length, 1, "Tab swipe pushState navigation to #schedules must trigger 1 fetch");

  // 2) If hashchange also fires immediately after route() (normal link click), must NOT double-fetch!
  for (const fn of listeners.get("hashchange") ?? []) fn();
  assert.equal(apiCalls.length, 1, "hashchange immediately following onRoute('schedules') must not double-fetch");

  // 3) Navigating away and returning triggers 1 fresh fetch
  loc.hash = "#todo";
  api.onRoute!("todo");
  loc.hash = "#schedules";
  api.onRoute!("schedules");
  assert.equal(apiCalls.length, 2, "Returning to #schedules after leaving must trigger 1 fresh fetch");
});
