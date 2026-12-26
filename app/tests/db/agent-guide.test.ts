import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { agentGuides, needsAgentGuide } from "../../src/ui/agent-guide.ts";

test("登録の有無ではなく有効な接続の有無で案内を切り替える", () => {
  const onlyRegistered = { connected: false };
  const idle = { connected: true, recentlyActive: false };
  assert.equal(needsAgentGuide([]), true);
  assert.equal(needsAgentGuide([onlyRegistered]), true);
  assert.equal(needsAgentGuide([idle]), false);
  assert.equal(needsAgentGuide([onlyRegistered, idle]), false);
});

test("チャット用には現在の接続先だけを含め、CLI用は公開ガイドと一致する", () => {
  const site = readFileSync("../docs/site/index.html", "utf8");
  const options = agentGuides("https://board.example.test");
  assert.deepEqual(options.map(o => o.id), ["chatgpt", "claude", "codex", "other"]);
  assert.deepEqual(options.map(o => o.chat.url), ["https://chatgpt.com/", "https://claude.ai/new", undefined, undefined]);
  for (const { chat } of options) {
    assert.match(chat.text, /OAuth/);
    assert.match(chat.text, /教えてください。\s+https:\/\/board\.example\.test\/mcp$/);
    assert.doesNotMatch(chat.text, /marketplace|plugin install|token|api[_ -]?key/i);
  }
  assert.match(options[0].chat.text, /ChatGPT.*\n.*カスタムアプリ/);
  assert.match(options[1].chat.text, /Claude.*\n.*カスタムコネクタ/);
  assert.match(options[3].chat.text, /対応していれば/);
  const commands = options.flatMap(o => o.cli ? [o.cli.text] : []);
  assert.equal(commands.length, 2);
  for (const command of commands) assert.ok(site.includes("<code>" + command + "</code>"));
});
