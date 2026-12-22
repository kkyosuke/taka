import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";

// The board shell and the display form are templates mounted by separate scripts.
const owners = new Map([
  ["../docs/mockups/index.html", "../docs/mockups/filters.js"],
  ["scripts/assets.mjs", "public/live/ambience.js"],
]);
const source = /<select\b|createElement\(\s*["']select["']/i;

test("選択欄は共通部品で表示し、ネイティブselectを直接追加しない", () => {
  for (const dir of ["src", "public/live", "scripts", "../docs/mockups", "../docs/admin"]) {
    for (const file of readdirSync(dir, { recursive:true, encoding:"utf8" })) {
      if (!/\.(?:[cm]?[jt]sx?|html)$/.test(file) || file.endsWith(".bundle.js")) continue;
      const path = dir + "/" + file;
      if (!source.test(readFileSync(path, "utf8"))) continue;
      if (dir === "src") assert.equal(path, "src/ui/board-choice.tsx", path + " は BoardChoice を使用");
      const owner = owners.get(path) ?? path;
      assert.match(readFileSync(owner, "utf8"), /\bmountBoardChoices\(/, path + " の選択欄が未初期化");
    }
  }
});
