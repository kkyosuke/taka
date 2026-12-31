import assert from "node:assert/strict";
import { createRequire, findPackageJSON } from "node:module";
import test from "node:test";

// Inspect the actual install, including nested copies that a root-only check misses.
function dependency(name: string, parent: string) {
  const manifest = findPackageJSON(name, parent);
  assert.ok(manifest, name);
  return manifest;
}

function undiciVersion(parent: string) {
  return createRequire(parent)("undici/package.json").version as string;
}

test("Cloudflare 開発ツールは修正版の undici 8 を使い、dotenvx は 6 系を維持する", () => {
  for (const workspace of ["app", "cron"]) {
    const base = new URL("../../../" + workspace + "/package.json", import.meta.url).href;
    const wrangler = dependency("wrangler", base);
    for (const parent of [wrangler, dependency("miniflare", base),
      dependency("miniflare", wrangler), dependency("@cloudflare/workers-utils", wrangler)]) {
      const version = undiciVersion(parent);
      const [major, minor, patch] = version.split(".").map(Number);
      assert.ok(major === 8 && (minor > 14 || (minor === 14 && patch >= 1)), version);
    }
  }
  const openNext = dependency("@opennextjs/cloudflare", import.meta.url);
  assert.match(undiciVersion(dependency("@dotenvx/dotenvx", openNext)), /^6\./);
});

test("app・cron の直接依存と Wrangler が使う Miniflare は修正版の ws 8 を読み込む", () => {
  for (const workspace of ["app", "cron"]) {
    const base = new URL("../../../" + workspace + "/package.json", import.meta.url).href;
    for (const parent of [base, dependency("wrangler", base)]) {
      const miniflare = dependency("miniflare", parent);
      const version = createRequire(miniflare)("ws/package.json").version as string;
      const [major, minor, patch] = version.split(".").map(Number);
      assert.ok(major === 8 && (minor > 23 || (minor === 23 && patch >= 4)), version);
    }
  }
});
