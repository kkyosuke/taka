import { test } from "node:test";
import assert from "node:assert/strict";
import { transformSync } from "esbuild";
import { assetLookup, localPath, recordRoute } from "../impact/sources.ts";

test("アクセス先を既知の画面・APIファイルに限定し、外部URL・動的な値を記録しない", () => {
  const base = "http://localhost:3142";
  assert.equal(localPath("https://example.test/api/tasks", base), undefined);
  const sources = new Set<string>();
  for (const path of ["/invite/sample?key=value", "/_admin", "/api/tasks/123/attachments/photo.png"]) {
    recordRoute(sources, localPath(path, base)!);
  }
  assert.deepEqual(sources, new Set([
    "app/src/app/invite/[token]/page.tsx",
    "app/src/app/%5Fadmin/[[...section]]/route.ts",
    "app/src/app/api/tasks/[id]/attachments/[[...file]]/route.ts",
    "app/src/app/api/tasks/[[...path]]/route.ts",
  ]));
});

test("CSSの使用範囲を元の入力に戻し、範囲のないCSSとJSでは全入力を含める", () => {
  const { code, map } = transformSync(".first { color: blue }\n.second { color: red }", {
    loader: "css", minify: true, sourcemap: "external", sourcesContent: false,
  });
  const lookup = assetLookup({
    "/combined.css": { files: ["first.css", "second.css"], css: { map: JSON.parse(map), lines: [1, 1] } },
    "/combined.js": { files: ["src/ui/board.ts", "public/demo/example.js"] },
  });
  const start = code.indexOf(".second");
  assert.deepEqual([...lookup("/combined.css", [{ start, end: code.trim().length }])], ["app/second.css"]);
  assert.deepEqual([...lookup("/combined.css")], ["app/first.css", "app/second.css"]);
  assert.deepEqual([...lookup("/combined.js")], ["app/src/ui/board.ts", "docs/mockups/example.js"]);
  assert.deepEqual([...lookup("/live/plan-dialog.css")], ["app/public/live/plan-dialog.css"]);
  assert.equal(lookup("/unknown.js").size, 0);
});
