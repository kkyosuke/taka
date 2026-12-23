import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  adminPath,
  appPath,
  boardLaunchTarget,
  isAllowedAdminNext,
  legacyBoardHashPattern,
  sitePath,
} from "../../src/shared/routes.ts";

const testDir = dirname(fileURLToPath(import.meta.url));

test("公開サイト・ボード・運営管理のルート定数と安全なリダイレクト判定を検証する", () => {
  assert.equal(sitePath, "/");
  assert.equal(appPath, "/app");
  assert.equal(adminPath, "/_admin");

  for (const ok of [
    "/_admin",
    "/_admin/users",
    "/_admin/announcements",
    "/_admin/operators",
    "/_admin/logs",
    "/_admin/support",
  ]) {
    assert.equal(isAllowedAdminNext(ok), true, ok);
  }
  for (const bad of [
    "/admin",
    "/admin/users",
    "/_admin/other",
    "/_admin/users/extra",
    "/_admin/../app",
    "//evil.example/_admin",
    "https://evil.example/_admin",
    "",
    undefined,
    null,
  ]) {
    assert.equal(isAllowedAdminNext(bad), false, String(bad));
  }

  assert.equal(boardLaunchTarget(), "/app");
  assert.equal(
    boardLaunchTarget({ query: "?launch=home", entry: "?launch=home#todo" }),
    "/app?launch=home",
  );
  assert.equal(
    boardLaunchTarget({ query: "?launch=home", entry: "?launch=home#todo" }, true),
    "/app?launch=home#todo",
  );
});

test("旧ボード用ハッシュだけを /app 転送対象とし、LP セクションのハッシュは維持する", () => {
  for (const boardHash of [
    "#todo",
    "#tasks",
    "#tasks/task_123-abc",
    "#schedules",
    "#schedules/plan/sched_1",
    "#notices",
    "#notices/n1",
    "#notifications",
    "#agents",
    "#integrations",
    "#instructions",
    "#account",
    "#plan",
    "#support",
    "#create",
    "#projects",
    "#display",
    "#mcp/agent-1",
  ]) {
    assert.equal(legacyBoardHashPattern.test(boardHash), true, boardHash);
  }
  for (const siteOrBadHash of [
    "",
    "#",
    "#top",
    "#usage",
    "#plugins",
    "#mcp",
    "#news",
    "#contact",
    "#tasks/a/b",
    "#tasks/<script>",
  ]) {
    assert.equal(legacyBoardHashPattern.test(siteOrBadHash), false, siteOrBadHash);
  }
});

test("/admin ルートは廃止され、/app と /_admin が noindex ヘッダーを付与する", () => {
  assert.equal(existsSync(join(testDir, "../../src/app/admin")), false);
  const rootRoute = readFileSync(join(testDir, "../../src/app/route.ts"), "utf8");
  const appRoute = readFileSync(join(testDir, "../../src/app/app/route.ts"), "utf8");
  const adminRoute = readFileSync(
    join(testDir, "../../src/app/%5Fadmin/[[...section]]/route.ts"),
    "utf8",
  );
  assert.equal(rootRoute.includes("X-Robots-Tag"), false);
  assert.ok(appRoute.includes('"X-Robots-Tag": "noindex, nofollow"'));
  assert.equal(
    adminRoute.match(/"X-Robots-Tag": "noindex, nofollow"/g)?.length,
    2,
  );
});
