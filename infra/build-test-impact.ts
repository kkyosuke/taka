import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import {
  type ImpactFile, validSpecOutputPattern, validateImpact, validateObservation,
} from "./test-impact.ts";

// Run after all shards, with the locked TypeScript version, never in the pre-install plan job.
export function dependencyGraph(root: string, tracked: Set<string>) {
  const config = ts.readConfigFile(join(root, "app/tsconfig.json"), ts.sys.readFile);
  if (config.error) throw Error("Cannot load app tsconfig");
  const { options } = ts.parseJsonConfigFileContent(config.config, ts.sys, join(root, "app"));
  const cache = ts.createModuleResolutionCache(root, path => path, options);
  const edges = new Map<string, string[]>();
  function direct(file: string) {
    if (edges.has(file)) return edges.get(file)!;
    const dependencies = new Set<string>();
    if (/\.[cm]?[jt]sx?$/.test(file)) {
      const path = join(root, file);
      const source = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest);
      function resolve(name: string) {
        if (!/^(?:\.{1,2}\/|@\/|@taka\/)/.test(name)) return;
        const result = ts.resolveModuleName(name, path, options, ts.sys, cache).resolvedModule;
        if (!result) return; // Generated files and assets without TS modules are handled by the browser.
        const target = relative(root, realpathSync(result.resolvedFileName));
        if (tracked.has(target)) dependencies.add(target);
      }
      function visit(node: ts.Node) {
        if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
            node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) {
          resolve(node.moduleSpecifier.text);
        }
        if (ts.isCallExpression(node) && node.arguments.length &&
            (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
             (ts.isIdentifier(node.expression) && node.expression.text === "require")) &&
            ts.isStringLiteralLike(node.arguments[0])) {
          resolve(node.arguments[0].text);
        }
        ts.forEachChild(node, visit);
      }
      visit(source);
    }
    const result = [...dependencies];
    edges.set(file, result);
    return result;
  }
  return (roots: string[]) => {
    const seen = new Set(roots);
    for (const file of seen) for (const dependency of direct(file)) seen.add(dependency);
    for (const root of roots) seen.delete(root);
    return [...seen].sort();
  };
}

export function buildImpact(
  shards: unknown[], sha: string, tracked: Set<string>, dependencies: (roots: string[]) => string[],
): ImpactFile {
  const data: ImpactFile = { version: 1, sha, specs: {} };
  for (const [i, input] of shards.entries()) {
    const part = input as { sha: string; shard: { current: number; total: number }; specs: Record<string, unknown> };
    if (part?.sha !== sha || part.shard?.current !== i + 1 || part.shard.total !== shards.length ||
        !Object.keys(part.specs).length) throw Error("Missing or mismatched test shard");
    for (const [spec, entry] of Object.entries(part.specs)) {
      if (!validSpecOutputPattern.test(spec) || !tracked.has("app/" + spec) || data.specs[spec]) {
        throw Error("Duplicate or unknown spec");
      }
      validateObservation(entry, tracked);
      data.specs[spec] = {
        tests: entry.tests,
        sources: entry.sources,
        imports: dependencies(["app/" + spec, ...entry.sources]),
      };
    }
  }
  validateImpact(data, sha, tracked);
  return data;
}

if (import.meta.main) {
  const [dir, output] = process.argv.slice(2);
  const sha = process.env.GITHUB_SHA!;
  const tracked = new Set(execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" }).split("\0").filter(Boolean));
  const total = readdirSync(dir).length;
  const parts = Array.from({ length: total }, (_, i) =>
    JSON.parse(readFileSync(join(dir, "impact-" + (i + 1) + ".json"), "utf8")));
  const data = buildImpact(parts, sha, tracked, dependencyGraph(process.cwd(), tracked));
  writeFileSync(output, JSON.stringify(data));
  console.log("Indexed specs:", Object.keys(data.specs).length);
}
