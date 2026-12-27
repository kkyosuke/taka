import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import ts from "typescript";
import * as scheduleValues from "@taka/mcp/schedule-values";
import * as schedules from "@taka/mcp/schedules";
import * as sharedCompanions from "../../src/shared/companions.ts";
import * as uiCompanions from "../../src/ui/companions.ts";
import * as sharedHomeScreen from "../../src/shared/home-screen.ts";
import * as uiHomeScreen from "../../src/ui/home-screen.ts";
import * as sharedLoginId from "../../src/shared/login-id.ts";
import * as libLoginId from "../../src/lib/login-id.ts";

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function walkTs(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (["node_modules", ".next", ".open-next", "dist"].includes(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkTs(full, out);
    else if (/\.(ts|tsx|mts|mjs)$/.test(entry.name)) out.push(full);
  }
  return out;
}

function resolveAppImport(fromFile: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = resolve(appDir, "src", spec.slice(2));
  else if (spec.startsWith(".")) base = resolve(dirname(fromFile), spec);
  else return null;
  const candidates = [
    base,
    base + ".ts",
    base + ".tsx",
    base + ".mjs",
    base + ".js",
    base.replace(/\.js$/, ".ts"),
    base.replace(/\.js$/, ".tsx"),
    join(base, "index.ts"),
    join(base, "index.tsx"),
    join(base, "index.js"),
  ];
  for (const candidate of candidates) {
    try {
      if (statSync(candidate).isFile()) return candidate;
    } catch {
      // keep searching
    }
  }
  return null;
}

type ImportEdge = {
  from: string;
  spec: string;
  resolved: string | null;
  isTypeOnly: boolean;
};

function collectImports(dir: string): { files: string[]; edges: ImportEdge[] } {
  const files = walkTs(dir);
  const edges: ImportEdge[] = [];
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
    const from = relative(appDir, file);
    for (const stmt of sf.statements) {
      if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
        const spec = stmt.moduleSpecifier.text;
        const clause = stmt.importClause;
        const isTypeOnly = Boolean(
          clause?.isTypeOnly ||
            (clause &&
              !clause.name &&
              clause.namedBindings &&
              ts.isNamedImports(clause.namedBindings) &&
              clause.namedBindings.elements.length > 0 &&
              clause.namedBindings.elements.every((el) => el.isTypeOnly)),
        );
        const target = resolveAppImport(file, spec);
        edges.push({ from, spec, resolved: target ? relative(appDir, target) : null, isTypeOnly });
      } else if (
        ts.isExportDeclaration(stmt) &&
        stmt.moduleSpecifier &&
        ts.isStringLiteral(stmt.moduleSpecifier)
      ) {
        const spec = stmt.moduleSpecifier.text;
        const target = resolveAppImport(file, spec);
        edges.push({
          from,
          spec,
          resolved: target ? relative(appDir, target) : null,
          isTypeOnly: Boolean(stmt.isTypeOnly),
        });
      }
    }
  }
  return { files: files.map((f) => relative(appDir, f)), edges };
}

test("ブラウザ向け board.bundle.js は Zod ランタイムを含まず軽量に保たれる", () => {
  const boardTs = readFileSync(join(appDir, "src/ui/board.ts"), "utf8");
  assert.doesNotMatch(boardTs, /from\s+["']@taka\/mcp\/schedules["']/);
  assert.match(boardTs, /from\s+["']@taka\/mcp\/schedule-values["']/);

  const built = buildSync({
    entryPoints: [join(appDir, "src/ui/board.ts")],
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    minify: true,
  });
  const bundle = built.outputFiles[0]?.text ?? "";
  assert.doesNotMatch(bundle, /\$ZodError|ZodError/);
  assert.ok(
    Buffer.byteLength(bundle, "utf8") < 35_000,
    `board.bundle.js is too large (${Buffer.byteLength(bundle, "utf8")} bytes)`,
  );
});

test("@taka/mcp の純粋値モジュールは SDK・Zod・ORM に依存せず、projects.ts は純粋パスを使う", () => {
  for (const spec of [
    "@taka/mcp/task-values",
    "@taka/mcp/instruction-hooks",
    "@taka/mcp/schedule-values",
  ]) {
    const resolved = fileURLToPath(import.meta.resolve(spec));
    const src = readFileSync(resolved, "utf8");
    assert.doesNotMatch(src, /from\s+["'](?:zod|drizzle-orm|@modelcontextprotocol\/sdk)/, spec);
  }
  const projectsSrc = readFileSync(join(appDir, "src/server/tasks/projects.ts"), "utf8");
  assert.doesNotMatch(projectsSrc, /from\s+["']@taka\/mcp\/instructions["']/);
  assert.match(projectsSrc, /from\s+["']@taka\/mcp\/instruction-hooks["']/);
});

test("app/src の層境界: server -> ui / server -> lib / shared -> 上位層 / db -> better-auth の逆依存がない", () => {
  const { edges } = collectImports(join(appDir, "src"));
  const violations: string[] = [];

  for (const edge of edges) {
    if (edge.from.startsWith("src/shared/")) {
      if (
        edge.resolved &&
        (edge.resolved.startsWith("src/server/") ||
          edge.resolved.startsWith("src/ui/") ||
          edge.resolved.startsWith("src/app/") ||
          edge.resolved.startsWith("src/lib/"))
      ) {
        violations.push(`shared -> higher: ${edge.from} -> ${edge.resolved}`);
      }
      if (/^(?:zod|drizzle-orm|better-auth|@modelcontextprotocol\/sdk)/.test(edge.spec)) {
        violations.push(`shared -> external SDK/ORM: ${edge.from} -> ${edge.spec}`);
      }
    }
    if (edge.from.startsWith("src/server/")) {
      if (edge.resolved?.startsWith("src/ui/")) {
        violations.push(`server -> ui: ${edge.from} -> ${edge.resolved}`);
      }
      if (edge.resolved?.startsWith("src/app/")) {
        violations.push(`server -> app: ${edge.from} -> ${edge.resolved}`);
      }
      if (!edge.isTypeOnly && edge.resolved?.startsWith("src/lib/")) {
        violations.push(`server -> lib: ${edge.from} -> ${edge.resolved}`);
      }
      if (
        !edge.from.startsWith("src/server/db/") &&
        !edge.isTypeOnly &&
        edge.spec === "drizzle-orm/d1"
      ) {
        violations.push(`direct drizzle-orm/d1 outside server/db: ${edge.from}`);
      }
    }
    if (edge.from === "src/server/db/index.ts" && edge.spec.startsWith("better-auth")) {
      violations.push(`server/db/index.ts -> better-auth: ${edge.spec}`);
    }
    if (
      edge.from === "src/app/startup-companion.ts" &&
      (edge.resolved?.startsWith("src/ui/companions") ||
        edge.resolved?.startsWith("src/ui/home-screen"))
    ) {
      violations.push(`startup-companion -> ui: ${edge.from} -> ${edge.resolved}`);
    }
    if (edge.from.startsWith("src/app/") && !edge.isTypeOnly && edge.spec === "drizzle-orm") {
      violations.push(`app -> drizzle-orm: ${edge.from}`);
    }
    if (edge.resolved?.startsWith("scripts/")) {
      violations.push(`src -> scripts: ${edge.from} -> ${edge.resolved}`);
    }
  }

  assert.deepEqual(violations, []);
});

test("app/src 内にファイル単位の循環依存（ランタイム・型を含む）が存在しない", () => {
  const { files, edges } = collectImports(join(appDir, "src"));
  const adj = new Map<string, Set<string>>();
  for (const f of files) adj.set(f, new Set());
  for (const e of edges) {
    if (e.resolved && adj.has(e.resolved)) adj.get(e.from)?.add(e.resolved);
  }

  const state = new Map<string, number>();
  const stack: string[] = [];
  const cycles: string[][] = [];
  function dfs(u: string) {
    state.set(u, 1);
    stack.push(u);
    for (const v of adj.get(u) ?? []) {
      const s = state.get(v) ?? 0;
      if (s === 1) cycles.push([...stack.slice(stack.indexOf(v)), v]);
      else if (s === 0) dfs(v);
    }
    stack.pop();
    state.set(u, 2);
  }
  for (const f of files) {
    if (!state.get(f)) dfs(f);
  }
  assert.deepEqual(cycles, []);
});

test("runtime.ts と runtime-cloudflare.ts の両方が server-only を宣言し、typeof 専用参照は import type を使う", () => {
  for (const file of ["src/lib/runtime.ts", "src/lib/runtime-cloudflare.ts"]) {
    const src = readFileSync(join(appDir, file), "utf8");
    assert.match(src, /^import\s+["']server-only["'];/m, file);
  }

  const hayateTools = readFileSync(join(appDir, "src/server/tasks/hayate-tools.ts"), "utf8");
  assert.match(hayateTools, /\btype\s+listTasks\b/);

  const memberPush = readFileSync(join(appDir, "src/server/notifications/member-push.ts"), "utf8");
  assert.match(memberPush, /\btype\s+memberDeliveryTopics\b/);

  const delivery = readFileSync(join(appDir, "src/server/notifications/delivery.ts"), "utf8");
  assert.match(delivery, /\btype\s+memberDeliveryTopics\b/);
});

test("分離した純粋モジュールは既存公開パスの再エクスポートと動作が完全一致する", () => {
  // @taka/mcp/schedule-values <-> @taka/mcp/schedules
  assert.equal(schedules.MAX_STEP_DAY_OFFSET, scheduleValues.MAX_STEP_DAY_OFFSET);
  assert.deepEqual(schedules.WORKDAY_WEEKDAYS, scheduleValues.WORKDAY_WEEKDAYS);
  assert.equal(schedules.WORKDAY_WEEKDAY_MASK, scheduleValues.WORKDAY_WEEKDAY_MASK);
  assert.equal(schedules.ALL_WEEKDAYS_MASK, scheduleValues.ALL_WEEKDAYS_MASK);
  assert.equal(schedules.weekdaysToMask, scheduleValues.weekdaysToMask);
  assert.equal(schedules.maskToWeekdays, scheduleValues.maskToWeekdays);
  assert.equal(schedules.stepStartOffsetMinutes, scheduleValues.stepStartOffsetMinutes);
  assert.equal(schedules.parentMinOffsetMinutes, scheduleValues.parentMinOffsetMinutes);
  assert.equal(schedules.validateStepStarts, scheduleValues.validateStepStarts);

  // shared/companions <-> ui/companions
  assert.deepEqual(
    uiCompanions.catalog.options.map((c) => ({
      id: c.id,
      name: c.name,
      front: c.front,
      launchColor: c.launchColor,
      voice: c.voice,
    })),
    sharedCompanions.catalog.options.map((c) => ({
      id: c.id,
      name: c.name,
      front: c.front,
      launchColor: c.launchColor,
      voice: c.voice,
    })),
  );
  for (const c of uiCompanions.catalog.options) {
    assert.equal(typeof c.takeoff.duration, "number");
    assert.equal(typeof c.celebrate, "function");
  }

  // shared/home-screen <-> ui/home-screen
  assert.equal(uiHomeScreen.homeCookie, sharedHomeScreen.homeCookie);
  for (const id of ["hayate", "nagi", "akane", "unknown", undefined]) {
    assert.equal(uiHomeScreen.homeChoice(id)?.id, sharedHomeScreen.homeChoice(id)?.id);
  }
  assert.equal(typeof uiHomeScreen.homeChoice("nagi")?.takeoff.duration, "number");
  assert.equal(typeof uiHomeScreen.homeChoice("nagi")?.celebrate, "function");
  assert.equal(uiHomeScreen.homeLaunch, sharedHomeScreen.homeLaunch);
  assert.equal(uiHomeScreen.homeScreen, sharedHomeScreen.homeScreen);

  // shared/login-id <-> lib/login-id
  assert.equal(libLoginId.emailAddress, sharedLoginId.emailAddress);
  assert.equal(libLoginId.loginAddress, sharedLoginId.loginAddress);
  assert.equal(libLoginId.loginId, sharedLoginId.loginId);
});
