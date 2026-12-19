import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const root = new URL("../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), "utf8");
const manifest = (path: string) => JSON.parse(read(path));
const plugin = "plugins/taka/";
const origin = "https://taka.kyosuke.dev";

test("配布するプラグインは本番の MCP のみを指定し、認証情報を含まない", () => {
  const codex = manifest(plugin + ".codex-plugin/plugin.json");
  const claude = manifest(plugin + ".claude-plugin/plugin.json");
  assert.equal(codex.interface.displayName, "TAKA");
  assert.equal(codex.interface.websiteURL, origin + "/");
  assert.equal(claude.version, codex.version);
  assert.equal(codex.mcpServers, "./.mcp.json");
  assert.deepEqual(manifest(plugin + codex.mcpServers), {
    mcpServers: { taka: { type: "http", url: origin + "/mcp" } },
  });
  const skill = read(plugin + "skills/taka/SKILL.md");
  assert.ok(skill.includes(origin + "/mcp"));
  assert.match(skill, /ボードの巡回/);
  assert.match(skill, /assigned_only: true/);
  assert.match(skill, /個別の仕事/);
  for (const path of [
    ".agents/plugins/marketplace.json",
    ".claude-plugin/marketplace.json",
  ]) {
    const marketplace = manifest(path);
    const entry = marketplace.plugins[0];
    assert.equal(entry.name + "@" + marketplace.name, "taka@taka");
    assert.equal(entry.source.path ?? entry.source, "./plugins/taka");
  }
});
