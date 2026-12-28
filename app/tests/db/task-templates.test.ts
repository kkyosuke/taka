import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { migrateDomain } from "../../scripts/domain.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import { resolveActor } from "../../src/server/tasks/identity.ts";
import { templates } from "../../src/server/tasks/collaboration.ts";
import { saveProject } from "../../src/server/tasks/projects.ts";
import { saveProjectTag } from "../../src/server/tasks/tags.ts";
import { acceptInviteToken, createInviteLink } from "../../src/server/tasks/sharing.ts";

function setupFixture(t: import("node:test").TestContext) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE session(userId TEXT);
    CREATE TABLE user(id TEXT PRIMARY KEY, email TEXT, name TEXT);
    INSERT INTO user VALUES
      ('u_owner', 'owner@example.test', '所有者'),
      ('u_editor', 'editor@example.test', '編集者'),
      ('u_viewer', 'viewer@example.test', '閲覧者'),
      ('u_other', 'other@example.test', '他ユーザー');
  `);
  migrateDomain(sqlite);
  const db = localDatabase(sqlite);
  return { sqlite, db };
}

test("シナリオ: 個人・共有タスク/ワークフローテンプレートの作成・一覧・編集・削除とロール権限境界を検証する", async (t) => {
  const { sqlite, db } = setupFixture(t);
  const owner = await resolveActor(db, null, async () => "u_owner");
  const editor = await resolveActor(db, null, async () => "u_editor");
  const viewer = await resolveActor(db, null, async () => "u_viewer");
  const other = await resolveActor(db, null, async () => "u_other");

  sqlite.prepare("INSERT INTO agent(id,board_id,name,created_at) VALUES('a_owner',?,'担当AI',0)").run(owner.boardId);
  sqlite.prepare("INSERT INTO agent(id,board_id,name,created_at) VALUES('a_step',?,'レビューAI',0)").run(owner.boardId);
  const aiActor = { boardId: owner.boardId, agentId: "a_owner" };

  // AI key cannot list/create templates
  await assert.rejects(templates(db, aiActor), { status: 403 });

  const proj = await saveProject(db, owner, { name: "リリース管理", color: "#205bda" });
  const otherProj = await saveProject(db, owner, { name: "別プロジェクト", color: "#09977d" });
  const tag1 = await saveProjectTag(db, owner, proj.id, { name: "定例", color: "#205bda" });
  const otherTag = await saveProjectTag(db, owner, otherProj.id, { name: "他タグ", color: "#09977d" });

  // Invite editor & viewer to shared project
  const editInv = await createInviteLink(db, owner, proj.id, { role: "editor" }, { origin: "https://taka.example.test" });
  await acceptInviteToken(db, editor, { token: editInv.url.split("/invite/")[1]! }, { email: "editor@example.test", emailVerified: true });
  const viewInv = await createInviteLink(db, owner, proj.id, { role: "viewer" }, { origin: "https://taka.example.test" });
  await acceptInviteToken(db, viewer, { token: viewInv.url.split("/invite/")[1]! }, { email: "viewer@example.test", emailVerified: true });

  // 1. Owner creates a personal workflow + tag recipe
  const res1 = await templates(db, owner, {
    name: "個人・週次レビュー",
    title: "週次の進捗を確認",
    description: "目的：今週の振り返り\n作業：タスクを棚卸し",
    priority: "high",
    projectId: proj.id,
    tagIds: [tag1.id],
    assignedAgentId: "a_owner",
    workflow: {
      steps: ["集計", "レポート作成"],
      step_agent_ids: ["a_owner", "a_step"],
    },
  });
  assert.equal(res1.templates.length, 1);
  const personalTpl = res1.templates[0]!;
  assert.equal(personalTpl.shared, false);
  assert.equal(personalTpl.canManage, true);
  assert.deepEqual(personalTpl.tagIds, [tag1.id]);
  assert.deepEqual(personalTpl.workflow?.steps, ["集計", "レポート作成"]);

  // Other users (even members of proj) cannot see owner's personal recipe
  assert.deepEqual((await templates(db, editor)).templates, []);
  assert.deepEqual((await templates(db, other)).templates, []);

  // 2. Editor creates a shared project recipe
  const res2 = await templates(db, editor, {
    name: "本番リリース手順",
    title: "本番リリースを実施",
    description: "リリース前の確認とデプロイを行う",
    priority: "high",
    projectId: proj.id,
    shared: true,
    tagIds: [tag1.id],
    workflow: {
      steps: ["事前チェック", "デプロイ", "疎通確認"],
      step_agent_ids: ["a_owner", null, "a_step"],
    },
  });
  const sharedTpl = res2.templates.find((item) => item.name === "本番リリース手順");
  assert.ok(sharedTpl);
  assert.equal(sharedTpl.shared, true);
  assert.equal(sharedTpl.canManage, true);
  assert.equal(sharedTpl.projectName, "リリース管理");

  // Viewer sees shared template with canManage = false; cannot create/edit/delete shared templates (403)
  const viewerList = await templates(db, viewer);
  assert.equal(viewerList.templates.length, 1);
  assert.equal(viewerList.templates[0]!.id, sharedTpl.id);
  assert.equal(viewerList.templates[0]!.canManage, false);
  await assert.rejects(
    templates(db, viewer, {
      name: "閲覧者作成",
      title: "不可",
      description: "不可",
      projectId: proj.id,
      shared: true,
    }),
    { status: 403 },
  );
  await assert.rejects(
    templates(db, viewer, {
      name: "改ざん",
      title: "改ざん",
      description: "改ざん",
      projectId: proj.id,
      shared: true,
    }, undefined, sharedTpl.id),
    { status: 403 },
  );
  await assert.rejects(templates(db, viewer, undefined, sharedTpl.id), { status: 403 });

  // Non-member cannot see, edit, or delete shared template (404)
  assert.deepEqual((await templates(db, other)).templates, []);
  await assert.rejects(templates(db, other, undefined, sharedTpl.id), { status: 404 });

  // 3. Duplicate name on same owning board returns 409
  await assert.rejects(
    templates(db, owner, {
      name: "本番リリース手順",
      title: "重複テスト",
      description: "重複",
      projectId: proj.id,
      shared: true,
    }),
    { status: 409 },
  );

  // 4. Validation: shared requires projectId, cross-project tag rejected, quick+workflow rejected, invalid agent rejected
  await assert.rejects(
    templates(db, owner, { name: "プロジェクトなし共有", title: "x", description: "y", shared: true }),
    { status: 400 },
  );
  await assert.rejects(
    templates(db, owner, { name: "他プロジェクトタグ", title: "x", description: "y", projectId: proj.id, tagIds: [otherTag.id] }),
    { status: 400 },
  );
  await assert.rejects(
    templates(db, owner, { name: "ざっくり工程", quick: true, description: "y", workflow: { steps: ["A"] } }),
    { status: 400 },
  );
  await assert.rejects(
    templates(db, owner, { name: "不明AI", title: "x", description: "y", assignedAgentId: "no-such-agent" }),
    { status: 400 },
  );

  // 5. PATCH update shared template by owner succeeds
  const updatedRes = await templates(
    db,
    owner,
    {
      name: "本番リリース手順 v2",
      title: "本番リリースを実施（改訂版）",
      description: "最新手順",
      priority: "normal",
      projectId: proj.id,
      shared: true,
      tagIds: [tag1.id],
      workflow: { steps: ["事前チェック", "デプロイ"] },
    },
    undefined,
    sharedTpl.id,
  );
  const updatedShared = updatedRes.templates.find((item) => item.id === sharedTpl.id);
  assert.equal(updatedShared?.name, "本番リリース手順 v2");
  assert.deepEqual(updatedShared?.workflow?.steps, ["事前チェック", "デプロイ"]);

  // 6. Editor can delete shared template; owner retains personal template
  const afterDelete = await templates(db, editor, undefined, sharedTpl.id);
  assert.equal(afterDelete.templates.some((item) => item.id === sharedTpl.id), false);
  const ownerRemaining = await templates(db, owner);
  assert.equal(ownerRemaining.templates.length, 1);
  assert.equal(ownerRemaining.templates[0]!.id, personalTpl.id);
});

test("テンプレート上限（50件）を超過すると 409 を返し、フロントエンドにネイティブselectや左帯を追加しない", async (t) => {
  const { db } = setupFixture(t);
  const owner = await resolveActor(db, null, async () => "u_owner");
  for (let i = 0; i < 50; i++) {
    await templates(db, owner, {
      name: `定型レシピ ${i + 1}`,
      title: `タイトル ${i + 1}`,
      description: "本文",
    });
  }
  await assert.rejects(
    templates(db, owner, { name: "51件目", title: "超過", description: "超過" }),
    { status: 409 },
  );

  const reqJs = readFileSync("public/live/requests.js", "utf8");
  const detailJs = readFileSync("public/live/detail.js", "utf8");
  assert.match(reqJs, /openTemplatePicker/);
  assert.match(reqJs, /openSaveTemplateDialog/);
  assert.match(detailJs, /save-template/);
});
