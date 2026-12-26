import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path: string) => readFileSync(path, "utf8");

test("スマホのタスク一覧スクロール時に下部フッター(nav)が独立GPUレイヤーで固定維持され、親headerに固定解除プロパティが入らない", () => {
  const appCss = read("../docs/mockups/app.css");
  const boardCss = read("public/live/board.css");

  // docs/mockups/app.css: mobile nav pins to bottom and promotes its own GPU layer
  const appMobileIdx = appCss.indexOf("@media (max-width: 800px)");
  assert.ok(appMobileIdx >= 0, "app.css must have @media (max-width: 800px)");
  const appMobile = appCss.slice(appMobileIdx);
  const appNavBlock = appMobile.match(/\bnav\s*\{([^}]*)\}/);
  assert.ok(appNavBlock, "app.css mobile block must define nav");
  assert.match(appNavBlock[1], /position:\s*fixed/);
  assert.match(appNavBlock[1], /bottom:\s*0/);
  assert.match(appNavBlock[1], /transform:\s*translate3d\(\s*0,\s*0,\s*0\s*\)/);
  assert.match(appNavBlock[1], /backface-visibility:\s*hidden/);
  assert.match(appNavBlock[1], /will-change:\s*transform/);

  // app/public/live/board.css: authenticated mobile nav reinforces viewport pinning + GPU compositing
  const boardNavBlock = boardCss.match(/body\[data-authenticated\]\s+nav\s*\{([^}]*)\}/);
  assert.ok(boardNavBlock, "board.css must define body[data-authenticated] nav");
  assert.match(boardNavBlock[1], /position:\s*fixed/);
  assert.match(boardNavBlock[1], /inset:\s*auto\s+0\s+0\s+0/);
  assert.match(boardNavBlock[1], /transform:\s*translate3d\(\s*0,\s*0,\s*0\s*\)/);
  assert.match(boardNavBlock[1], /backface-visibility:\s*hidden/);
  assert.match(boardNavBlock[1], /will-change:\s*transform/);
  // Must NOT clip the protruding orb (-34px above nav)
  assert.doesNotMatch(boardNavBlock[1], /overflow\s*:\s*(hidden|clip)/);
  assert.doesNotMatch(boardNavBlock[1], /contain\s*:\s*[^;]*(paint|strict|content)/);

  // Ancestor body > header must NEVER establish a fixed-position containing block via transform/filter/contain
  const headerBlock = appCss.match(/body\s*>\s*header\s*\{([^}]*)\}/);
  assert.ok(headerBlock, "app.css must define body > header");
  assert.match(headerBlock[1], /position:\s*sticky/);
  assert.doesNotMatch(
    headerBlock[1],
    /\b(transform|translate|filter|backdrop-filter|perspective|contain|will-change)\s*:/,
  );

  // Task list prevents horizontal layout-viewport drift on mobile using clip (never hidden, which breaks sticky)
  assert.match(
    boardCss,
    /body\[data-authenticated\]:has\(#page-tasks:not\(\[hidden\]\)\)\s*\{[^}]*overflow-x:\s*clip/,
    "board.css must clip horizontal overflow on mobile task list without creating a scroll container",
  );
  assert.doesNotMatch(
    boardCss,
    /body\[data-authenticated\]:has\(#page-tasks:not\(\[hidden\]\)\)\s*\{[^}]*overflow-x:\s*hidden/,
  );

  // Explicit stacking floor for authenticated header above task list cards (lowered to 2 only on #page-todo by todo-flight.css)
  assert.match(
    boardCss,
    /body\[data-authenticated\]\s*>\s*header\s*\{[^}]*z-index:\s*3/,
    "board.css must keep body[data-authenticated] > header at z-index: 3 above task list rows",
  );
});

test("todo-keyboard-open のフッター非表示は #page-todo 表示中のみに限定され、タスク一覧では発動しない", () => {
  const deckCss = read("../docs/mockups/deck.css");
  assert.match(
    deckCss,
    /body\.todo-keyboard-open:has\(#page-todo:not\(\[hidden\]\)\)\s+nav\[aria-label="メイン"\]\s*\{[^}]*visibility:\s*hidden/,
  );
  // Ensure no unguarded .todo-keyboard-open nav rule exists
  assert.doesNotMatch(
    deckCss,
    /body\.todo-keyboard-open\s+nav/,
  );
});
