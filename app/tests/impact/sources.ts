import { readFileSync, readdirSync } from "node:fs";
import { SourceMap, type SourceMapPayload } from "node:module";

// Keep only local, known repository paths. Never persist URLs, IDs or response bodies.
export function localPath(raw: string, base: string) {
  const url = URL.parse(raw, base);
  return url?.origin === new URL(base).origin ? url.pathname : undefined;
}

function routePattern(file: string) {
  const parts = file.split("/").slice(0, -1).map(segment => {
    if (segment.startsWith("[[...")) return "(?:/.*)?";
    if (segment.startsWith("[...")) return "/.+";
    if (segment.startsWith("[")) return "/[^/]+";
    return "/" + decodeURIComponent(segment).replace(/[.*+?^$()|[\]\\{}]/g, "\\$&");
  });
  return new RegExp("^" + parts.join("") + "/?$");
}

const routes = readdirSync("src/app", { recursive: true, encoding: "utf8" })
  .filter(file => /(^|\/)(route\.ts|page\.tsx)$/.test(file))
  .map(file => ({ match: routePattern(file), source: "app/src/app/" + file }));

export function recordRoute(sources: Set<string>, path: string) {
  for (const { match, source } of routes) {
    if (match.test(path)) sources.add(source);
  }
}

type Bundle = { files: string[]; css?: { map: SourceMapPayload; lines: number[] } };
type Range = { start: number; end: number };

export function assetLookup(
  bundles: Record<string, Bundle> = JSON.parse(readFileSync(".generated/impact-bundles.json", "utf8")),
) {
  const direct = new Map<string, string>();
  for (const [dir, prefix] of [
    ["public/live", "/live/"], ["../docs/mockups", "/demo/"],
    ["../docs/site", "/site/"], ["../docs/admin", "/demo/admin/"],
  ]) {
    for (const name of readdirSync(dir)) {
      if (!/\.(js|css)$/.test(name) || name.endsWith(".bundle.js")) continue;
      direct.set(prefix + name, dir + "/" + name);
    }
  }
  direct.set("/live/task-message.bundle.js", "src/ui/task-message.ts");
  const maps = new Map<string, SourceMap>();
  return (path: string, ranges?: Range[]) => {
    const files = new Set<string>();
    const add = (file: string) => {
      if (file.startsWith("public/demo/")) file = "../docs/mockups/" + file.slice("public/demo/".length);
      files.add(file.startsWith("../") ? file.slice(3) : "app/" + file);
    };
    const file = direct.get(path);
    if (file) add(file);
    const bundle = bundles[path];
    if (bundle) {
      // JS can contain top-level side effects. Include all inputs of an executed bundle.
      // esbuild minifies each stylesheet bundle to a single line.
      const { css } = bundle;
      if (css && ranges) {
        if (!maps.has(path)) maps.set(path, new SourceMap(css.map));
        const index = (offset: number) => {
          const entry = maps.get(path)!.findEntry(0, offset);
          if (!("originalLine" in entry)) return -1;
          let line = entry.originalLine;
          return css.lines.findIndex(size => (line -= size) < 0);
        };
        for (const range of ranges) {
          const first = index(range.start);
          const last = index(range.end - 1);
          if (first < 0 || last < first) bundle.files.forEach(add);
          else bundle.files.slice(first, last + 1).forEach(add);
        }
      } else {
        bundle.files.forEach(add);
      }
    }
    return files;
  };
}
