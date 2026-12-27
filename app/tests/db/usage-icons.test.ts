import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("使用量だけに統計キーと1対1の装飾アイコンを表示する", () => {
  const panel = readFileSync("src/app/account/plan-panel.tsx", "utf8");
  const paths = panel.match(/const usageSymbols = \{([\s\S]*?)\n\}/)?.[1] ?? "";
  const icons = [...paths.matchAll(/(\w+): "([^"]+)"/g)];
  const keys = [...panel.matchAll(/key: "(\w+Limit(?:Bytes)?)"/g)].map(m => m[1]);
  assert.equal(keys.length, 6);
  assert.deepEqual(icons.map(m => m[1]).sort(), keys.sort());
  assert.equal(new Set(icons.map(m => m[2])).size, 6);
  assert.match(panel, /section === "usage" && \(\s*<svg\s+className="usage-symbol"[^>]*aria-hidden="true"[^>]*focusable="false"[^>]*>\s*<path d=\{usageSymbols\[row.key\]\}/);
});
