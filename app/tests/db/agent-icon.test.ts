import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { encode } from "@jimp/jpeg-js";
import { PNG } from "pngjs";
import { migrateDomain } from "../../scripts/domain.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import {
  getAgentIcon,
  removeAgentIcon,
  saveAgentIcon,
} from "../../src/server/agent-icon.ts";
import { manage } from "../../src/server/tasks/identity.ts";
import { boardSnapshot, recordEvent, writeTask } from "../../src/server/tasks/service.ts";
import {
  AGENT_ICON_MAX_BYTES,
  agentIconPresetIds,
  agentIconUrl,
  inferAgentIconPreset,
  isAgentIconPreset,
  resolveAgentIcon,
} from "../../src/shared/agent-icons.ts";

function setupDb(t: TestContext) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec(`
    CREATE TABLE session(userId TEXT);
    CREATE TABLE user(
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL DEFAULT 'User',
      email TEXT NOT NULL,
      emailVerified INTEGER NOT NULL DEFAULT 1,
      createdAt TEXT NOT NULL DEFAULT '2025-01-01T00:00:00.000Z'
    );
    INSERT INTO user(id,name,email,emailVerified) VALUES
      ('u1','Owner1','u1@example.test',1),
      ('u2','Owner2','u2@example.test',1);
  `);
  migrateDomain(sqlite);
  sqlite.exec(`
    PRAGMA foreign_keys = ON;
    INSERT INTO board VALUES('b1','u1',0),('b2','u2',0);
    INSERT INTO board_plan(board_id,plan_id,tier,updated_at) VALUES
      ('b1','pro','pro',0),('b2','pro','pro',0);
  `);
  return { sqlite, db: localDatabase(sqlite) };
}

function makeJpeg(size: number, fill: number) {
  return new Uint8Array(
    encode({ data: Buffer.alloc(size * size * 4, fill), width: size, height: size }, 85).data,
  );
}

function makePng(size: number, alpha = 255) {
  const png = new PNG({ width: size, height: size });
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = 32;
    png.data[i + 1] = 128;
    png.data[i + 2] = 220;
    png.data[i + 3] = i % 8 === 0 ? alpha : 255;
  }
  return new Uint8Array(PNG.sync.write(png));
}

function iconRequest(bytes: Uint8Array<ArrayBuffer>, contentType: string) {
  return new Request("http://local.test/api/tasks/agents/a/icon", {
    method: "POST",
    headers: { "Content-Type": contentType },
    body: bytes,
  });
}

test("エージェント名からサービスアイコンを推測し、未該当名や境界値では頭文字へフォールバックする", () => {
  assert.equal(inferAgentIconPreset("Codex"), "codex");
  assert.equal(inferAgentIconPreset("OpenAI Codex CLI"), "codex");
  assert.equal(inferAgentIconPreset("コーデックス担当"), "codex");
  assert.equal(inferAgentIconPreset("Claude Code"), "claude");
  assert.equal(inferAgentIconPreset("クロードレビュー"), "claude");
  assert.equal(inferAgentIconPreset("Anthropic Bot"), "claude");
  assert.equal(inferAgentIconPreset("ChatGPT"), "chatgpt");
  assert.equal(inferAgentIconPreset("ChatGPT Web"), "chatgpt");
  assert.equal(inferAgentIconPreset("GPT-5 Worker"), "chatgpt");
  assert.equal(inferAgentIconPreset("my-gpt4-helper"), "chatgpt");
  assert.equal(inferAgentIconPreset("OpenAI Assistant"), "chatgpt");
  assert.equal(inferAgentIconPreset("Gemini"), "gemini");
  assert.equal(inferAgentIconPreset("Gemini CLI"), "gemini");
  assert.equal(inferAgentIconPreset("ジェミニ調査"), "gemini");
  assert.equal(inferAgentIconPreset("Grok"), "grok");
  assert.equal(inferAgentIconPreset("Grok Bot"), "grok");
  assert.equal(inferAgentIconPreset("グロック"), "grok");
  assert.equal(inferAgentIconPreset("xAI Helper"), "grok");
  assert.equal(inferAgentIconPreset("GitHub Copilot"), "copilot");
  assert.equal(inferAgentIconPreset("Cursor Agent"), "cursor");
  assert.equal(inferAgentIconPreset("DeepSeek R1"), "deepseek");
  assert.equal(inferAgentIconPreset("Perplexity Search"), "perplexity");
  assert.equal(inferAgentIconPreset("Antigravity"), "antigravity");

  // Unrelated names and partial substrings must not false-positive.
  assert.equal(inferAgentIconPreset("レビュー担当"), null);
  assert.equal(inferAgentIconPreset("maxai"), null);
  assert.equal(inferAgentIconPreset("調査と検証を担当する長い名前のエージェント"), null);
  assert.equal(inferAgentIconPreset("   "), null);
  assert.equal(inferAgentIconPreset(null), null);

  // Explicit preset overrides name inference, and "initial" forces initial letter.
  const forcedInitial = resolveAgentIcon("Claude Code", "initial", 1);
  assert.equal(forcedInitial.kind, "initial");
  assert.equal(forcedInitial.initial, "C");

  const explicitPreset = resolveAgentIcon("社内レビュー担当", "grok", 2);
  assert.equal(explicitPreset.kind, "preset");
  assert.equal(explicitPreset.preset, "grok");
  assert.equal(explicitPreset.inferred, false);

  const autoInferred = resolveAgentIcon("Grok Bot", null, 3);
  assert.equal(autoInferred.kind, "preset");
  assert.equal(autoInferred.preset, "grok");
  assert.equal(autoInferred.inferred, true);

  const fallback = resolveAgentIcon("調査担当", null, 1);
  assert.equal(fallback.kind, "initial");
  assert.equal(fallback.initial, "調");

  assert.ok(agentIconPresetIds.every((id) => isAgentIconPreset(id)));
  assert.equal(isAgentIconPreset("unknown"), false);
  assert.equal(agentIconUrl("a/b", "rev-1"), "/api/tasks/agents/a%2Fb/icon?v=rev-1");
});

test("エージェントのプリセット設定・カスタム画像保存・置換・削除・ボード境界・DB制約を検証する", async (t) => {
  const { sqlite, db } = setupDb(t);
  const owner1 = { boardId: "b1", userId: "u1" } as const;
  const owner2 = { boardId: "b2", userId: "u2" } as const;

  // Create with valid preset, default null, and reject invalid preset.
  const created = await manage(db, owner1, ["agents"], "POST", {
    name: "コード担当",
    iconPreset: "claude",
  });
  assert.ok("id" in created && "iconPreset" in created);
  assert.equal(created.iconPreset, "claude");

  const autoAgent = await manage(db, owner1, ["agents"], "POST", { name: "Grok Bot" });
  assert.ok("id" in autoAgent && "iconPreset" in autoAgent);
  assert.equal(autoAgent.iconPreset, null);

  await assert.rejects(
    manage(db, owner1, ["agents"], "POST", { name: "不正", iconPreset: "evil-svg" }),
    { status: 400 },
  );

  // PATCH preset to another preset, "initial", and back to null (auto).
  const patched = await manage(db, owner1, ["agents", created.id], "PATCH", {
    iconPreset: "grok",
  });
  assert.deepEqual(patched, { iconPreset: "grok" });
  const toInitial = await manage(db, owner1, ["agents", created.id], "PATCH", {
    iconPreset: "initial",
  });
  assert.deepEqual(toInitial, { iconPreset: "initial" });
  const toAuto = await manage(db, owner1, ["agents", created.id], "PATCH", {
    iconPreset: null,
  });
  assert.deepEqual(toAuto, { iconPreset: null });

  // Invalid preset or cross-board PATCH is rejected.
  await assert.rejects(
    manage(db, owner1, ["agents", created.id], "PATCH", { iconPreset: "invalid" }),
    { status: 400 },
  );
  await assert.rejects(
    manage(db, owner2, ["agents", created.id], "PATCH", { iconPreset: "codex" }),
    { status: 404 },
  );

  // Save custom JPEG & transparent PNG icons, reject invalid formats/sizes/cross-board.
  const revJpeg = await saveAgentIcon(
    db,
    owner1.boardId,
    created.id,
    iconRequest(makeJpeg(128, 120), "image/jpeg"),
  );
  const loadedJpeg = await getAgentIcon(db, owner1.boardId, created.id, revJpeg);
  assert.equal(loadedJpeg?.media, "image/jpeg");
  assert.ok((loadedJpeg?.bytes.length ?? 0) > 0);
  // Cross-board read/write/delete denied with null / 404.
  assert.equal(await getAgentIcon(db, owner2.boardId, created.id, revJpeg), null);
  await assert.rejects(
    saveAgentIcon(db, owner2.boardId, created.id, iconRequest(makeJpeg(128, 90), "image/jpeg")),
    { status: 404 },
  );
  await assert.rejects(removeAgentIcon(db, owner2.boardId, created.id), { status: 404 });

  // Invalid content-type (both PNG and valid JPEG bytes), wrong dimensions, malformed bytes, oversized body rejected without losing saved icon.
  await assert.rejects(
    saveAgentIcon(db, owner1.boardId, created.id, iconRequest(makePng(128), "image/webp")),
    { status: 415 },
  );
  await assert.rejects(
    saveAgentIcon(db, owner1.boardId, created.id, iconRequest(makeJpeg(128, 120), "image/webp")),
    { status: 415 },
  );
  await assert.rejects(
    saveAgentIcon(db, owner1.boardId, created.id, iconRequest(makeJpeg(64, 120), "image/jpeg")),
    { status: 415 },
  );
  await assert.rejects(
    saveAgentIcon(db, owner1.boardId, created.id, iconRequest(makePng(64), "image/png")),
    { status: 415 },
  );
  await assert.rejects(
    saveAgentIcon(db, owner1.boardId, created.id, iconRequest(new Uint8Array([0xff, 0xd8]), "image/jpeg")),
    { status: 415 },
  );
  await assert.rejects(
    saveAgentIcon(
      db,
      owner1.boardId,
      created.id,
      iconRequest(new Uint8Array(AGENT_ICON_MAX_BYTES + 128), "image/jpeg"),
    ),
    { status: 413 },
  );
  assert.ok(await getAgentIcon(db, owner1.boardId, created.id, revJpeg));

  // Replace with 128x128 transparent PNG -> old revision becomes invalid.
  const revPng = await saveAgentIcon(
    db,
    owner1.boardId,
    created.id,
    iconRequest(makePng(128, 0), "image/png"),
  );
  assert.notEqual(revPng, revJpeg);
  assert.equal(await getAgentIcon(db, owner1.boardId, created.id, revJpeg), null);
  const loadedPng = await getAgentIcon(db, owner1.boardId, created.id, revPng);
  assert.equal(loadedPng?.media, "image/png");
  assert.ok((loadedPng?.bytes.length ?? 0) > 0);

  // boardSnapshot exposes iconPreset and iconRevision.
  const snap = await boardSnapshot(db, owner1);
  const snapAgent = snap.agents.find((a) => a.id === created.id);
  assert.equal(snapAgent?.iconPreset, null);
  assert.equal(snapAgent?.iconRevision, revPng);

  // Explicit icon removal works cleanly.
  await removeAgentIcon(db, owner1.boardId, created.id);
  assert.equal(await getAgentIcon(db, owner1.boardId, created.id, revPng), null);

  // Re-upload and verify deleteAgent removes agent_icon atomically (and preserves it if deletion is blocked by active work).
  const revBeforeDelete = await saveAgentIcon(
    db,
    owner1.boardId,
    created.id,
    iconRequest(makeJpeg(128, 80), "image/jpeg"),
  );
  const ai = { boardId: "b1", agentId: created.id } as const;
  const activeTask = await writeTask(db, ai, { title: "進行中" });
  await recordEvent(db, ai, activeTask.id, "claim", { assignedOnly: false });
  await assert.rejects(manage(db, owner1, ["agents", created.id], "DELETE", {}), { status: 409 });
  assert.ok(await getAgentIcon(db, owner1.boardId, created.id, revBeforeDelete));

  await recordEvent(db, ai, activeTask.id, "complete", { version: 1, message: "完了" });
  await manage(db, owner1, ["agents", created.id], "DELETE", {});
  assert.equal(await getAgentIcon(db, owner1.boardId, created.id, revBeforeDelete), null);
  assert.equal(
    sqlite.prepare("SELECT COUNT(*) AS n FROM agent_icon WHERE agent_id=?").get(created.id)?.n,
    0,
  );
  await assert.rejects(
    saveAgentIcon(db, owner1.boardId, created.id, iconRequest(makeJpeg(128, 60), "image/jpeg")),
    { status: 404 },
  );

  // DB CHECK constraints reject invalid preset/media/size directly at SQLite level.
  assert.throws(
    () => sqlite.prepare("UPDATE agent SET icon_preset='bogus' WHERE id=?").run(autoAgent.id),
    /CHECK constraint failed/,
  );
  assert.throws(
    () =>
      sqlite
        .prepare("INSERT INTO agent_icon(agent_id,revision,media,data) VALUES(?,?,?,?)")
        .run(autoAgent.id, "r1", "image/svg+xml", "YWJj"),
    /CHECK constraint failed/,
  );
  assert.throws(
    () =>
      sqlite
        .prepare("INSERT INTO agent_icon(agent_id,revision,media,data) VALUES(?,?,?,?)")
        .run(autoAgent.id, "r1", "image/png", ""),
    /CHECK constraint failed/,
  );
});
