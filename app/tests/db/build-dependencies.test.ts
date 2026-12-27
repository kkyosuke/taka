import assert from "node:assert/strict";
import { createRequire, findPackageJSON } from "node:module";
import test from "node:test";

// Follow the consumers so a different, hoisted copy cannot mask an old nested dependency.
function consumer(...path: string[]) {
  let parent = import.meta.url;
  for (const name of path) {
    const manifest = findPackageJSON(name, parent);
    assert.ok(manifest, name);
    parent = manifest;
  }
  return createRequire(parent);
}

test("Drizzle の TS ローダーで修正版 esbuild を使って変換できる", () => {
  const loader = consumer("drizzle-kit", "@esbuild-kit/esm-loader");
  const core = createRequire(loader.resolve("@esbuild-kit/core-utils"));
  const version = core("esbuild/package.json").version as string;
  const [major, minor] = version.split(".").map(Number);
  assert.ok(major > 0 || minor >= 25, version);
  const { transformSync } = loader("@esbuild-kit/core-utils");
  const { code } = transformSync("export const label: string = 'demo';", "schema.ts");
  assert.match(code, /demo/);
  assert.doesNotMatch(code, /: string/);
});

test("OpenNext の圧縮プラグインで修正版 Terser を使って圧縮できる", async () => {
  const aws = consumer("@opennextjs/cloudflare", "@opennextjs/aws");
  const plugin = createRequire(aws.resolve("@node-minify/terser"));
  const version = plugin("terser/package.json").version as string;
  const [major, minor, patch] = version.split(".").map(Number);
  assert.ok(major === 5 && (minor > 51 || (minor === 51 && patch >= 3)), version);
  const { terser } = aws("@node-minify/terser");
  const { code } = await terser({ content: "console.log(1 + 2);" });
  assert.match(code, /console\.log\(3\)/);
});
