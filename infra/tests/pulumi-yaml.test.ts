import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const fromPulumi = createRequire(createRequire(import.meta.url).resolve("@pulumi/pulumi"));

test("Pulumi が解決する js-yaml 4 は GHSA-crgq-37j7-w85h の修正版を使う", () => {
  const { version } = fromPulumi("js-yaml/package.json");
  const [major, minor] = version.split(".").map(Number);
  assert.ok(major === 4 && minor >= 4, version);
});

test("Pulumi の YAML 依存でプロジェクト設定の文字列と真偽値を往復できる", () => {
  const yaml = fromPulumi("js-yaml");
  const project = { name: "example", runtime: { name: "nodejs", options: { typescript: false } } };
  assert.deepEqual(yaml.load(yaml.dump(project)), project);
});
