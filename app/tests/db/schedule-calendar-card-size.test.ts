import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

function loadCalendarClient() {
  const window: Record<string, unknown> = {};
  runInNewContext(readFileSync("public/live/schedule-calendar.js", "utf8"), { window });
  return window.takaScheduleCalendar as {
    buildMonthGrid: (month: string) => Array<{ date: string; day: number; inMonth: boolean; isoWeekday: number }>;
  };
}

test("月・週・日のカレンダーカード（.sched-cal-stage）は統一サイズ定数で固定され、6行月を含め全月が切れずに収まる", () => {
  const css = readFileSync("public/live/board.css", "utf8");
  const cal = loadCalendarClient();

  const layoutMatch = css.match(/\.sched-cal-layout\s*\{([^}]*)\}/);
  assert.ok(layoutMatch, ".sched-cal-layout ルールが存在する");
  const heightVarMatch = layoutMatch[1].match(/--sched-cal-card-height:\s*(\d+)px;/);
  assert.ok(heightVarMatch, "--sched-cal-card-height が px 定数で定義されている");
  const cardHeight = Number(heightVarMatch[1]);
  assert.equal(cardHeight, 404, "6行月グリッドが収まる 404px に統一されている");

  // 2025〜2027 の全36ヶ月（5行月・6行月を含む）が cardHeight 内に収まることを検証
  let sawFiveRow = false;
  let sawSixRow = false;
  for (const year of [2025, 2026, 2027]) {
    for (let month = 1; month <= 12; month++) {
      const ym = `${year}-${String(month).padStart(2, "0")}`;
      const cells = cal.buildMonthGrid(ym);
      const rows = cells.length / 7;
      if (rows === 5) sawFiveRow = true;
      if (rows === 6) sawSixRow = true;
      // border(2) + padding(24) + weekday header(~22) + rows*54 + (rows-1)*5
      const contentHeight = 2 + 24 + 22 + rows * 54 + (rows - 1) * 5;
      assert.ok(
        contentHeight <= cardHeight,
        `${ym} (${rows}行, ${contentHeight}px) がカード高さ ${cardHeight}px に収まること`,
      );
    }
  }
  assert.ok(sawFiveRow && sawSixRow, "5行月と6行月の両方を検証した");

  const stageMatch = css.match(/\.sched-cal-stage\s*\{([^}]*)\}/);
  assert.ok(stageMatch, ".sched-cal-stage ルールが存在する");
  assert.match(stageMatch[1], /box-sizing:\s*border-box;/);
  assert.match(stageMatch[1], /display:\s*flex;/);
  assert.match(stageMatch[1], /flex-direction:\s*column;/);
  assert.match(stageMatch[1], /height:\s*var\(--sched-cal-card-height\);/);
  assert.match(stageMatch[1], /min-height:\s*var\(--sched-cal-card-height\);/);
  assert.match(stageMatch[1], /max-height:\s*var\(--sched-cal-card-height\);/);
  assert.match(stageMatch[1], /overflow:\s*hidden;/);

  const weekdaysMatch = css.match(/\.sched-cal-weekdays\s*\{([^}]*)\}/);
  assert.ok(weekdaysMatch);
  assert.match(weekdaysMatch[1], /flex:\s*none;/);

  const gridMatch = css.match(/\.sched-cal-grid,\s*\.sched-cal-week-strip\s*\{([^}]*)\}/);
  assert.ok(gridMatch);
  assert.match(gridMatch[1], /flex:\s*none;/);
});

test("週表示の週間サマリーと日タイムラインは統一カード内で独立スクロールし、追加バーは下端固定される", () => {
  const css = readFileSync("public/live/board.css", "utf8");
  const js = readFileSync("public/live/schedule-calendar.js", "utf8");

  const overviewCss = css.match(/\.sched-cal-week-overview\s*\{([^}]*)\}/);
  assert.ok(overviewCss, ".sched-cal-week-overview CSS が存在する");
  assert.match(overviewCss[1], /flex:\s*1 1 auto;/);
  assert.match(overviewCss[1], /min-height:\s*0;/);
  assert.match(overviewCss[1], /overflow-y:\s*auto;/);
  assert.match(overviewCss[1], /overscroll-behavior:\s*contain;/);
  assert.match(overviewCss[1], /touch-action:\s*pan-y;/);

  const rowCss = css.match(/\.sched-cal-tl-row\s*\{([^}]*)\}/);
  assert.ok(rowCss);
  assert.match(rowCss[1], /flex:\s*none;/, "複数の予定がある時間帯を圧縮しない");
  const timelineCss = css.match(/\.sched-cal-timeline\s*\{([^}]*)\}/);
  assert.ok(timelineCss, ".sched-cal-timeline CSS が存在する");
  assert.match(timelineCss[1], /flex:\s*1 1 auto;/);
  assert.match(timelineCss[1], /min-height:\s*0;/);
  assert.match(timelineCss[1], /overflow-y:\s*auto;/);
  assert.match(timelineCss[1], /overscroll-behavior:\s*contain;/);
  assert.match(timelineCss[1], /touch-action:\s*pan-y;/);

  const footCss = css.match(/\.sched-cal-timeline__foot\s*\{([^}]*)\}/);
  assert.ok(footCss, ".sched-cal-timeline__foot CSS が存在する");
  assert.match(footCss[1], /flex:\s*none;/);

  // 日タイムラインの追加バーはスクロール領域ではなく stage 直下に配置して下端固定する
  assert.match(js, /stage\.append\(wrap,\s*addBar\);/);
  assert.doesNotMatch(js, /wrap\.append\(addBar\);/);

  // 週表示では週ストリップと週間予定サマリーを同じ stage 内に描画する（.sched-cal-event は重複させない）
  assert.match(js, /function renderWeekOverview\(stage,\s*daysMap,\s*today\)/);
  assert.match(js, /renderWeekOverview\(stage,\s*daysMap,\s*today\);/);
  const weekOverviewFn = js.match(/function renderWeekOverview[\s\S]*?\n  \}/);
  assert.ok(weekOverviewFn);
  assert.match(weekOverviewFn[0], /row\.className = "sched-cal-week-row";/);
  assert.doesNotMatch(weekOverviewFn[0], /sched-cal-event|sched-cal-hourly-pill/);
});

test("PC 801px 以上は月・週・日の全表示モードで同じ 2 カラム幅を維持し、日表示では右側に選択日サマリーを表示する", () => {
  const css = readFileSync("public/live/board.css", "utf8");
  const js = readFileSync("public/live/schedule-calendar.js", "utf8");

  assert.doesNotMatch(
    css,
    /\.sched-calendar:not\(\[data-zoom="day"\]\)\s*\.sched-cal-layout/,
    "日表示を 2 カラムから除外すると PC でカード幅が変わってしまうため禁止",
  );
  assert.match(
    css,
    /@media\s*\(min-width:\s*801px\)\s*\{\s*\.sched-calendar \.sched-cal-layout\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1\.15fr\)\s+minmax\(300px,\s*0\.85fr\);/,
  );
  assert.match(
    css,
    /\.sched-calendar \.sched-cal-agenda,\s*\.sched-calendar \.sched-cal-day-summary\s*\{[^}]*min-height:\s*var\(--sched-cal-card-height\);/,
  );
  assert.match(
    css,
    /\.sched-calendar\[data-zoom="day"\] \.sched-cal-day-summary:not\(\[hidden\]\)\s*\{[^}]*display:\s*flex;/,
  );

  // モバイルでは .sched-cal-day-summary を非表示にする
  const daySummaryBase = css.match(/\}\n\.sched-cal-day-summary\s*\{([^}]*)\}/);
  assert.ok(daySummaryBase);
  assert.match(daySummaryBase[1], /display:\s*none;/);

  // JS 側で daySummary 要素を描画・更新し、既存イベント行クラスと衝突しないこと
  assert.match(js, /<aside class="sched-cal-day-summary" aria-label="選択日の概要" hidden><\/aside>/);
  assert.match(js, /renderDaySummary\(daySummary,\s*dayItems\);/);
  const daySummaryFn = js.match(/function renderDaySummary[\s\S]*?\n  \}/);
  assert.ok(daySummaryFn);
  assert.doesNotMatch(daySummaryFn[0], /sched-cal-event|sched-cal-hourly-pill|sched-cal-add-day/);

  // 夜間・ダークモード配色も新要素に対応している
  assert.match(css, /& \.sched-cal-week-row\[aria-current="date"\]\s*\{[^}]*background:/);
  assert.match(css, /& \.sched-cal-week-row__summary\s*\{[^}]*color:/);
  assert.match(css, /& \.sched-cal-day-stats > div,\s*& \.sched-cal-day-summary__nav button\s*\{[^}]*background:/);
});
