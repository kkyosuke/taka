import { readFileSync } from "node:fs";

export const specPath = /^app\/tests\/[a-z0-9-]+\.spec\.ts$/;
export const validSpecOutputPattern = /^tests\/[a-z0-9-]+\.spec\.ts$/;
export type ObservedSpec = { tests: number; sources: string[] };
export type ImpactFile = {
  version: 1;
  sha: string;
  specs: Record<string, ObservedSpec & { imports: string[] }>;
};

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function validateObservation(value: unknown, tracked: Set<string>): asserts value is ObservedSpec {
  if (!isObject(value) || !Number.isSafeInteger(value.tests) || Number(value.tests) < 1 ||
      !Array.isArray(value.sources) || !value.sources.every(file => tracked.has(file))) {
    throw Error("Invalid test observations");
  }
}

export function validateImpact(data: unknown, sha: string, tracked: Set<string>): asserts data is ImpactFile {
  if (!isObject(data) || data.version !== 1 || data.sha !== sha || !/^[a-f0-9]{40}$/.test(sha) ||
      !isObject(data.specs)) throw Error("Invalid impact version or revision");

  const expected = new Set([...tracked].filter(file => file.startsWith("app/tests/") && file.endsWith(".spec.ts")));
  if (!expected.size) throw Error("No specs found");
  for (const [spec, value] of Object.entries(data.specs)) {
    if (!validSpecOutputPattern.test(spec) || !expected.delete("app/" + spec)) throw Error("Unknown spec");
    validateObservation(value, tracked);
    if (!("imports" in value) || !Array.isArray(value.imports) ||
        !value.imports.every(file => tracked.has(file))) throw Error("Invalid dependency");
  }
  if (expected.size) throw Error("Incomplete impact file");
}

export function readImpact(path: string, base: string, tracked: Set<string>) {
  const data: unknown = JSON.parse(readFileSync(path, "utf8"));
  validateImpact(data, base, tracked);
  return data;
}

// A selected PR job runs serially. Send broad changes through the existing eight shards.
const maxSerialTests = 160;
const sharedFiles = new Set([
  "bun.lock", "infra/ci-scope.ts", "infra/test-impact.ts", "infra/build-test-impact.ts",
  "app/scripts/assets.mjs", "app/src/app/layout.tsx",
  "app/playwright.ios-suite.ts", "app/playwright.shared.ts",
]);
function isShared(file: string) {
  return sharedFiles.has(file) ||
    /^(?:\.github\/workflows|infra\/ci|app\/tests\/impact|app\/drizzle)\//.test(file) ||
    /(?:^|\/)(?:package\.json|tsconfig[^/]*\.json|[^/]+\.config\.[cm]?[jt]s)$/.test(file);
}
const unitOnly = /^(?:app\/tests\/(?:db|mutations)|(?:infra|cron|mcp)\/tests)\//;

export function selectSpecs(
  changes: string[],
  impact: ImpactFile,
  tracked: Set<string>,
  exists: (path: string) => boolean,
  explicit: (path: string) => string[],
  explain: (line: string) => void,
): string[] | null {
  const selected = new Set<string>();
  for (const file of changes) {
    const name = /^[a-zA-Z0-9_.%/[\]-]+$/.test(file) ? "「" + file + "」" : "変更ファイル";
    if (isShared(file) || !exists(file) || (!tracked.has(file) && !specPath.test(file))) {
      explain(name + " は共通基盤または追加・削除を含むため全件実行");
      return null;
    }
    const reasons = new Map<string, string[]>();
    function add(spec: string, why: string) {
      if (!reasons.has(spec)) reasons.set(spec, []);
      reasons.get(spec)!.push(why);
    }
    for (const spec of explicit(file)) add(spec, specPath.test(file) ? "変更したテスト" : "既存ルール");
    for (const [spec, entry] of Object.entries(impact.specs)) {
      if (entry.sources.includes(file)) add(spec, "実行時に観測");
      if (entry.imports.includes(file)) add(spec, "import");
    }
    if (reasons.size === 0 && !unitOnly.test(file)) {
      explain(name + " の影響を判定できないため全件実行");
      return null;
    }
    for (const [spec, why] of reasons) {
      if (!exists("app/" + spec)) return null;
      selected.add(spec);
      explain(name + " → " + spec + "（" + why.join("・") + "）");
    }
  }
  const count = [...selected].reduce((n, spec) => n + (impact.specs[spec]?.tests ?? 1), 0);
  if (count > maxSerialTests) {
    explain("対象が " + maxSerialTests + " 件を超えるため全件を分割実行");
    return null;
  }
  return [...selected].sort();
}
