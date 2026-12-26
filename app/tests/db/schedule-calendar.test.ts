import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { runInNewContext } from "node:vm";
import { migrateDomain } from "../../scripts/domain.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import {
  DAY,
  HOUR,
  dayStart,
} from "../../src/server/schedules/clock.ts";
import {
  generateDay,
  manageSchedule,
  saveSchedule,
  scheduleCalendar,
} from "../../src/server/schedules/service.ts";
import { completeOwnTask } from "../../src/server/tasks/service.ts";

const day = "2025-02-03";
const start = dayStart(day);
const at = (hour: number) => new Date(start + hour * HOUR);

function fixture(t: TestContext) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec(
    "CREATE TABLE session(userId TEXT); CREATE TABLE user(id TEXT PRIMARY KEY,email TEXT); INSERT INTO user VALUES('u','u@example.test'),('v','v@example.test')",
  );
  migrateDomain(sqlite);
  sqlite.exec(
    "INSERT INTO board VALUES ('b','u',0),('other','v',0);" +
      "INSERT INTO board_plan(board_id,plan_id,tier,updated_at) VALUES ('b','pro','premium',0),('other','pro','premium',0);" +
      "INSERT INTO agent(id,board_id,name,created_at) VALUES('a','b','ハヤテAI',0),('d','other','他ボードAI',0);" +
      "INSERT INTO project(id,board_id,name,color,created_at) VALUES('p-own','b','運用','#2563eb',0);" +
      "INSERT INTO project(id,board_id,name,color,created_at) VALUES('p-shared','other','共有プロジェクト','#2563eb',0),('p-priv','other','非公開プロジェクト','#64748b',0);" +
      "INSERT INTO project_member(project_id,board_id,user_id,role,invited_by,joined_at,updated_at) VALUES('p-shared','other','u','viewer','v',0,0);",
  );
  return { sqlite, db: localDatabase(sqlite) };
}

test("scheduleCalendar API は認証・月形式・実績と予定の重複排除・月末スキップ・共有プロジェクト閲覧専用・他ボード隔離を正しく処理する", async (t) => {
  const { db } = fixture(t);
  const owner = { boardId: "b", userId: "u" };
  const aiActor = { boardId: "b", agentId: "a" };
  const otherAgent = { boardId: "other", agentId: "d" };
  const brief = { goal: "確認", work: "定期チェックを実行する", done: "結果を記録する" };

  // AI actors cannot access owner calendar endpoint (403).
  await assert.rejects(scheduleCalendar(db, aiActor, { month: "2025-02" }, at(10)), { status: 403 });

  // Invalid month formats and out-of-range years/months return 400.
  for (const badMonth of ["2025-13", "2025-00", "2025/02", "1999-12", "2101-01", "invalid"]) {
    await assert.rejects(scheduleCalendar(db, owner, { month: badMonth }, at(10)), { status: 400 });
  }

  // Own schedules: daily 09:00, hourly :00, monthly 31st 10:00 (skips Feb), owner-assigned daily 18:00.
  const daily = await saveSchedule(
    db,
    aiActor,
    { title: "毎朝チェック", project_id: "p-own", brief, time_zone: "Asia/Tokyo", rule: { frequency: "daily", hour: 9, minute: 0 } },
    at(0.5),
  );
  await saveSchedule(
    db,
    aiActor,
    { title: "毎時ヘルス確認", brief, time_zone: "Asia/Tokyo", rule: { frequency: "hourly", minute: 0 } },
    at(0.5),
  );
  await saveSchedule(
    db,
    aiActor,
    {
      title: "月末締め確認",
      brief,
      time_zone: "Asia/Tokyo",
      rule: { frequency: "monthly", day_of_month: 31, hour: 10, minute: 0 },
    },
    at(0.5),
  );
  await manageSchedule(
    db,
    owner,
    {
      title: "自分の夕方確認",
      brief,
      assignee: "owner",
      time_zone: "Asia/Tokyo",
      rule: { frequency: "daily", hour: 18, minute: 0 },
    },
    at(0.5),
  );

  // Other board: one shared project schedule (visible read-only) & one private schedule (must never leak).
  await saveSchedule(
    db,
    otherAgent,
    {
      title: "共有の朝会準備",
      brief,
      project_id: "p-shared",
      time_zone: "Asia/Tokyo",
      rule: { frequency: "daily", hour: 8, minute: 30 },
    },
    at(0.5),
  );
  await saveSchedule(
    db,
    otherAgent,
    {
      title: "他ボード秘密予定",
      brief,
      project_id: "p-priv",
      time_zone: "Asia/Tokyo",
      rule: { frequency: "daily", hour: 12, minute: 0 },
    },
    at(0.5),
  );
  // Schedule that initially ran in p-priv and later moved to p-shared: historical p-priv task must NOT leak!
  const moved = await saveSchedule(
    db,
    otherAgent,
    {
      title: "移行前の秘密回",
      brief,
      project_id: "p-priv",
      time_zone: "Asia/Tokyo",
      rule: { frequency: "daily", hour: 7, minute: 0 },
    },
    at(0.5),
  );

  // Materialize tasks on 2025-02-03 so calendar merges actual tasks + future occurrences without duplicates.
  await generateDay(db, day, at(8));
  // Removing the tag after the 09:00 run must not relabel that task.
  await saveSchedule(
    db, aiActor, { schedule_id: daily.id, version: daily.version, project_id: null }, at(9.5),
  );
  await saveSchedule(
    db,
    otherAgent,
    {
      schedule_id: moved.id,
      version: moved.version,
      title: "移行後の共有予定",
      project_id: "p-shared",
    },
    at(9.5),
  );

  const res = await scheduleCalendar(db, owner, { month: "2025-02" }, at(10.5));
  assert.equal(res.month, "2025-02");
  assert.equal(res.today, "2025-02-03");
  assert.equal(res.rangeStart, "2025-01-25");
  assert.equal(res.rangeEnd, "2025-03-07");

  // Materialized daily 09:00 on 2025-02-03 appears exactly once as kind="task" with taskId.
  const todayItems = res.days["2025-02-03"] ?? [];
  const dailyToday = todayItems.filter((item) => item.scheduleId === daily.id);
  assert.equal(dailyToday.length, 1);
  assert.equal(dailyToday[0].kind, "task");
  assert.ok(dailyToday[0].taskId);
  assert.equal(dailyToday[0].time, "09:00");
  assert.equal(dailyToday[0].agentName, "ハヤテAI");
  assert.equal(dailyToday[0].projectId, "p-own");
  assert.equal(dailyToday[0].canEdit, true);
  assert.equal(dailyToday[0].sharedProject, false);

  // Complete owner task and verify status reflects "completed".
  const ownerItem = todayItems.find((item) => item.title === "自分の夕方確認");
  assert.ok(ownerItem?.taskId);
  assert.equal(ownerItem.assignedToOwner, true);
  assert.equal(ownerItem.projectId, null);
  await completeOwnTask(db, owner, ownerItem.taskId, { assignmentVersion: 0 }, at(18.5));
  const afterComplete = await scheduleCalendar(db, owner, { month: "2025-02" }, at(19));
  const completedItem = (afterComplete.days["2025-02-03"] ?? []).find(
    (item) => item.taskId === ownerItem.taskId,
  );
  assert.equal(completedItem?.status, "completed");

  // Shared project schedule is visible read-only; private schedule from other board is excluded everywhere.
  const allEntries = Object.values(res.days).flat();
  const sharedToday = todayItems.filter((item) => item.title === "共有の朝会準備");
  assert.equal(sharedToday.length, 1);
  assert.equal(sharedToday[0].sharedProject, true);
  assert.equal(sharedToday[0].projectId, "p-shared");
  assert.ok(!allEntries.some((item) => item.projectId === "p-priv"));
  assert.equal(sharedToday[0].canEdit, false);
  assert.equal(
    allEntries.some((item) => item.title === "他ボード秘密予定"),
    false,
  );
  assert.equal(
    allEntries.some((item) => item.title === "移行前の秘密回"),
    false,
  );
  assert.equal(
    allEntries.some((item) => item.title === "移行後の共有予定" && item.sharedProject && !item.canEdit),
    true,
  );

  // Monthly 31st skips February 2025 cleanly.
  assert.equal(
    allEntries.some((item) => item.title === "月末締め確認"),
    false,
  );

  // Future day & cross-month padded week day (2025-03-01) have projected planned entries with hourly frequency.
  const tomorrow = res.days["2025-02-04"] ?? [];
  assert.ok(tomorrow.some((item) => item.kind === "planned" && item.title === "毎朝チェック"));
  assert.equal(tomorrow.find((item) => item.kind === "planned" && item.scheduleId === daily.id)?.projectId, null);
  assert.equal(tomorrow.find((item) => item.kind === "planned" && item.scheduleId === moved.id)?.projectId, "p-shared");
  assert.ok(tomorrow.filter((item) => item.frequency === "hourly").length === 24);
  assert.ok((res.days["2025-03-01"] ?? []).some((item) => item.title === "毎朝チェック"));

  // Omitting month defaults to current JST month.
  const defaultRes = await scheduleCalendar(db, owner, {}, new Date(start + 2 * DAY));
  assert.equal(defaultRes.month, "2025-02");
});

function loadCalendarClient() {
  const window: Record<string, unknown> = {};
  runInNewContext(readFileSync("public/live/schedule-calendar.js", "utf8"), { window });
  return window.takaScheduleCalendar as {
    ZOOM_LEVELS: string[];
    PINCH_ZOOM_IN_SCALE: number;
    PINCH_ZOOM_OUT_SCALE: number;
    nextZoomLevel: (current: string, scale: number) => string;
    smoothPinchVisualScale: (ratio: number) => number;
    buildMonthGrid: (month: string) => Array<{ date: string; day: number; inMonth: boolean; isoWeekday: number }>;
    buildWeekDays: (anchor: string) => Array<{ date: string; day: number; isoWeekday: number; weekdayLabel: string }>;
    groupDayEvents: (
      items: Array<Record<string, unknown>>,
      collapseHourly?: boolean,
    ) => { regular: Array<Record<string, unknown>>; hourlyGroups: Array<Record<string, unknown>> };
    seedRuleForDate: (date: string) => Record<string, unknown>;
    shiftDateByZoom: (date: string, zoom: string, delta: number) => string;
  };
}

test("クライアントのカレンダー計算（ピンチズーム遷移・月グリッド・週ストリップ・毎時まとめ・日付シフト・作成シード）が境界値を正しく扱う", () => {
  const cal = loadCalendarClient();

  // Pinch zoom state transitions
  assert.equal(cal.nextZoomLevel("month", 1.25), "week");
  assert.equal(cal.nextZoomLevel("week", 1.25), "day");
  assert.equal(cal.nextZoomLevel("day", 1.5), "day");
  assert.equal(cal.nextZoomLevel("day", 0.78), "week");
  assert.equal(cal.nextZoomLevel("week", 0.78), "month");
  assert.equal(cal.nextZoomLevel("month", 0.5), "month");
  assert.equal(cal.nextZoomLevel("week", 1.05), "week");
  assert.equal(cal.nextZoomLevel("month", NaN), "month");

  // Smooth damped pinch visual scale
  assert.equal(cal.smoothPinchVisualScale(1), 1);
  assert.equal(cal.smoothPinchVisualScale(NaN), 1);
  assert.equal(cal.smoothPinchVisualScale(0), 1);
  assert.ok(cal.smoothPinchVisualScale(1.3) > 1 && cal.smoothPinchVisualScale(1.3) < 1.22);
  assert.ok(cal.smoothPinchVisualScale(0.7) < 1 && cal.smoothPinchVisualScale(0.7) > 0.78);
  assert.ok(cal.smoothPinchVisualScale(1.6) > cal.smoothPinchVisualScale(1.2));

  // Month grid (2025-02 starts on Saturday -> Monday leading cell is 2025-01-27, 35 cells)
  const grid = Array.from(cal.buildMonthGrid("2025-02")).map((c) => ({ ...c }));
  assert.equal(grid.length, 35);
  assert.equal(grid[0].date, "2025-01-27");
  assert.equal(grid[0].inMonth, false);
  assert.equal(grid[5].date, "2025-02-01");
  assert.equal(grid[5].inMonth, true);

  // Week strip (2025-02-05 Wed -> Mon 2025-02-03 .. Sun 2025-02-09)
  const week = Array.from(cal.buildWeekDays("2025-02-05")).map((d) => ({ ...d }));
  assert.equal(week.length, 7);
  assert.equal(week[0].date, "2025-02-03");
  assert.equal(week[0].weekdayLabel, "月");
  assert.equal(week[6].date, "2025-02-09");
  assert.equal(week[6].weekdayLabel, "日");

  // Hourly grouping vs expanded mode
  const sample = [
    { scheduleId: "s1", title: "毎時チェック", frequency: "hourly", time: "09:00" },
    { scheduleId: "s1", title: "毎時チェック", frequency: "hourly", time: "10:00" },
    { scheduleId: "s2", title: "朝会", frequency: "daily", time: "08:30" },
  ];
  const collapsed = cal.groupDayEvents(sample, true);
  assert.equal(collapsed.regular.length, 1);
  assert.equal(collapsed.hourlyGroups.length, 1);
  assert.equal(collapsed.hourlyGroups[0].count, 2);
  assert.equal(collapsed.hourlyGroups[0].firstTime, "09:00");
  assert.equal(collapsed.hourlyGroups[0].lastTime, "10:00");

  const expanded = cal.groupDayEvents(sample, false);
  assert.equal(expanded.regular.length, 3);
  assert.equal(expanded.hourlyGroups.length, 0);
  assert.equal(expanded.regular[0].time, "08:30");

  // The same hourly schedule may change projects mid-day.
  const reassigned = cal.groupDayEvents([
    { ...sample[0], projectId: "p-own" },
    { ...sample[1], projectId: null },
  ]);
  assert.deepEqual(Array.from(reassigned.hourlyGroups, (g) => g.projectId), ["p-own", null]);

  // Seed rule pre-fills weekly weekday + monthly day
  assert.deepEqual({ ...cal.seedRuleForDate("2025-02-05") }, {
    frequency: "weekly",
    iso_weekday: 3,
    day_of_month: 5,
    hour: 9,
    minute: 0,
  });

  // Shift date by zoom including month-end clamping
  assert.equal(cal.shiftDateByZoom("2025-01-31", "month", 1), "2025-02-28");
  assert.equal(cal.shiftDateByZoom("2025-02-05", "week", 1), "2025-02-12");
  assert.equal(cal.shiftDateByZoom("2025-02-05", "day", -1), "2025-02-04");
});

test("定期タスク画面の予定一覧は左太枠カードを使わないシンプル行表示で、右上アイコン切替と月／週／日の日付セル寸法が統一されている", () => {
  const js = readFileSync("public/live/schedule-calendar.js", "utf8");
  const css = readFileSync("public/live/board.css", "utf8");

  // 右上のコンパクトなリスト／カレンダーアイコン切替
  assert.match(js, /const titleEl = page\?\.querySelector\(":scope > \.title"\);/);
  assert.match(js, /data-sched-view="list"[^>]*aria-label="リスト表示"/);
  assert.match(js, /data-sched-view="calendar"[^>]*aria-label="カレンダー表示"/);
  assert.match(css, /#page-schedules\[data-plan-detail\] :is\(\.sched-view-toggle, #schedule-calendar\)/);

  // 月・週・日の日付セル寸法を 54px で統一し、日タイムライン上端にも週ストリップを配置
  assert.match(js, /dayStrip\.className = "sched-cal-day-strip";/);
  assert.match(css, /\.sched-cal-cell,\s*\.sched-cal-week-day\s*\{[^}]*height:\s*54px;/s);
  assert.doesNotMatch(css, /\.sched-cal-week-day__bar\b/, "週表示の縦棒バーカードは廃止済み");

  // 予定一覧は左太枠カードをやめてドット付きフラット行表示にする
  assert.match(js, /class="sched-cal-event__dot"/);
  const eventCss = css.match(/\.sched-cal-event\s*\{([^}]*)\}/);
  assert.ok(eventCss, ".sched-cal-event CSS が存在する");
  assert.match(eventCss[1], /border:\s*0;/);
  assert.match(eventCss[1], /background:\s*transparent;/);
  assert.doesNotMatch(eventCss[1], /border-left:\s*4px/, "左太枠カード装飾を廃止している");

  // スムーズなピンチズーム（中点 transform-origin と復帰トランジション）
  assert.match(js, /setPinchOrigin\(t1, t2\)/);
  assert.match(css, /transform-origin:\s*var\(--cal-pinch-ox, 50%\)\s+var\(--cal-pinch-oy, 20%\);/);
  assert.match(css, /\.sched-cal-stage:not\(\[data-pinching="true"\]\)\s*\{[^}]*transition:\s*transform 220ms/s);
});

