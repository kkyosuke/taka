import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { migrateDomain } from "../../scripts/domain.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import { saveDuplicate, suggestDuplicates } from "../../src/server/tasks/duplicates.ts";
import { saveProject } from "../../src/server/tasks/projects.ts";
import { controlTask, completeOwnTask, saveRequest } from "../../src/server/tasks/service.ts";
import { acceptInviteToken, createInviteLink } from "../../src/server/tasks/sharing.ts";
import {
  DEFAULT_DUPLICATE_THRESHOLD,
  MAX_DUPLICATE_SUGGESTIONS,
  MIN_DUPLICATE_QUERY_LENGTH,
  normalizeDuplicateText,
  rankDuplicateCandidates,
  scoreDuplicateSimilarity,
} from "../../src/shared/duplicate-suggest.ts";

const ownerA = { boardId: "b1", userId: "u1" };
const userEditor = { boardId: "b2", userId: "u2" };
const userViewer = { boardId: "b3", userId: "u3" };
const userOutsider = { boardId: "b4", userId: "u4" };
const aiA1 = { boardId: "b1", agentId: "a1" };
const ORIGIN = "https://taka.example.test";

async function setupFixture(t: TestContext) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec(`
    CREATE TABLE session(userId TEXT);
    CREATE TABLE user(id TEXT PRIMARY KEY, name TEXT, email TEXT, emailVerified INTEGER DEFAULT 1, email_verified INTEGER DEFAULT 1);
    INSERT INTO user(id, name, email, emailVerified) VALUES
      ('u1', 'Owner Alice', 'owner@example.test', 1),
      ('u2', 'Editor Bob', 'editor@example.test', 1),
      ('u3', 'Viewer Carol', 'viewer@example.test', 1),
      ('u4', 'Outsider Dave', 'outsider@example.test', 1);
  `);
  migrateDomain(sqlite);
  sqlite.exec(`
    INSERT INTO board(id, owner_id, created_at) VALUES
      ('b1', 'u1', 1000),
      ('b2', 'u2', 1000),
      ('b3', 'u3', 1000),
      ('b4', 'u4', 1000);
    INSERT INTO board_plan(board_id, plan_id, tier, plan_tier, updated_at) VALUES
      ('b1', 'pro', 'pro', 'pro', 1000);
    INSERT INTO agent(id, board_id, name, created_at) VALUES
      ('a1', 'b1', 'Alpha AI', 1000);
    INSERT INTO legal_acceptance(user_id, kind, version, accepted_at)
      SELECT u.id, l.kind, max(l.version), 1000
      FROM user u CROSS JOIN legal_document l
      GROUP BY u.id, l.kind;
  `);
  const db = localDatabase(sqlite);
  const sharedProj = await saveProject(db, ownerA, { name: "共有プロダクト", color: "#205bda" });
  const privateProj = await saveProject(db, ownerA, { name: "所有者非公開", color: "#09977d" });
  const editorOwnProj = await saveProject(db, userEditor, { name: "編集者個人", color: "#b45309" });

  const join = async (actor: typeof userEditor, role: "editor" | "viewer", email: string) => {
    const link = await createInviteLink(
      db,
      ownerA,
      sharedProj.id,
      { role, expiresInDays: 7 },
      { origin: ORIGIN },
    );
    const token = link.url.split("/invite/")[1]!;
    await acceptInviteToken(db, actor, { token }, { email, emailVerified: true });
  };
  await join(userEditor, "editor", "editor@example.test");
  await join(userViewer, "viewer", "viewer@example.test");

  return { db, sharedProj, privateProj, editorOwnProj };
}

test("SSOT: 正規化・日本語/英語の類似度計算・完全一致/部分一致・同一プロジェクト加点・状態減衰と順位付け", () => {
  assert.equal(MIN_DUPLICATE_QUERY_LENGTH, 4);
  assert.equal(DEFAULT_DUPLICATE_THRESHOLD, 0.35);
  assert.equal(MAX_DUPLICATE_SUGGESTIONS, 3);

  assert.equal(
    normalizeDuplicateText("  #42 【請求書】ＰＤＦ出力（修正） tk-abc_12 "),
    "請求書 pdf出力 修正",
  );

  // Shorter than 4 compact chars yields 0
  assert.deepEqual(
    scoreDuplicateSimilarity(
      { title: "テスト" },
      { id: "t1", title: "テスト", status: "pending" },
    ),
    { score: 0, reason: "" },
  );

  // Exact normalized title match
  const exactActive = scoreDuplicateSimilarity(
    { title: "月次請求書PDFの修正" },
    { id: "t1", title: "月次請求書ＰＤＦの修正！", status: "in_progress" },
  );
  assert.equal(exactActive.score, 1);
  assert.equal(exactActive.reason, "タイトルが一致");

  const exactCancelled = scoreDuplicateSimilarity(
    { title: "月次請求書PDFの修正" },
    { id: "t2", title: "月次請求書PDFの修正", status: "cancelled" },
  );
  assert.equal(exactCancelled.score, 0.9);

  // Substring boost
  const substr = scoreDuplicateSimilarity(
    { title: "請求書PDF出力" },
    { id: "t3", title: "請求書PDF出力のレイアウト崩れを調査して修正する", status: "pending" },
  );
  assert.ok(substr.score >= 0.72, `expected substring boost >= 0.72, got ${substr.score}`);

  // Same-project boost and reason
  const diffProj = scoreDuplicateSimilarity(
    { title: "ログイン認証のトークン更新修正", projectId: "p1" },
    { id: "t4", title: "ログイン認証のトークン更新エラー調査", projectId: "p2", status: "pending" },
  );
  const sameProj = scoreDuplicateSimilarity(
    { title: "ログイン認証のトークン更新修正", projectId: "p1" },
    { id: "t4", title: "ログイン認証のトークン更新エラー調査", projectId: "p1", status: "pending" },
  );
  assert.ok(sameProj.score > diffProj.score, "same project should receive boost");
  assert.equal(sameProj.reason, "同じプロジェクトの類似タスク");

  // Unrelated text stays below threshold
  const unrelated = scoreDuplicateSimilarity(
    { title: "月次請求書PDFのレイアウト修正" },
    { id: "t5", title: "社内ランチ会の会場予約", status: "pending" },
  );
  assert.ok(unrelated.score < DEFAULT_DUPLICATE_THRESHOLD);

  // Ranking: excludeId, onlyRepresentatives, active > completed > cancelled, limit = 3
  const ranked = rankDuplicateCandidates(
    { title: "月次請求書PDFのレイアウト修正", projectId: "p1" },
    [
      { id: "self", title: "月次請求書PDFのレイアウト修正", status: "pending", projectId: "p1", updatedAt: 5000 },
      { id: "dup-member", title: "月次請求書PDFのレイアウト修正", status: "pending", projectId: "p1", duplicateOf: "c-active", updatedAt: 4000 },
      { id: "c-cancelled", title: "月次請求書PDFのレイアウト修正確認", status: "cancelled", projectId: "p1", updatedAt: 9000 },
      { id: "c-completed", title: "月次請求書PDFのレイアウト修正確認", status: "completed", projectId: "p1", updatedAt: 8000 },
      { id: "c-active", title: "月次請求書PDFのレイアウト修正確認", status: "in_progress", projectId: "p1", updatedAt: 7000 },
      { id: "c-other", title: "月次請求書PDFの印刷設定", status: "pending", projectId: "p1", updatedAt: 6000 },
      { id: "c-extra", title: "請求書PDFの発行フロー確認", status: "pending", projectId: "p1", updatedAt: 1000 },
    ],
    { excludeId: "self", onlyRepresentatives: true },
  );
  assert.equal(ranked.length, 3);
  assert.ok(!ranked.some((r) => r.candidate.id === "self"));
  assert.ok(!ranked.some((r) => r.candidate.id === "dup-member"));
  assert.deepEqual(
    ranked.map((r) => r.candidate.id),
    ["c-active", "c-completed", "c-cancelled"],
  );

  // Unrelated candidate below threshold is excluded by rankDuplicateCandidates
  assert.deepEqual(
    rankDuplicateCandidates(
      { title: "月次請求書PDFのレイアウト修正" },
      [{ id: "unrelated", title: "社内ランチ会の会場予約", status: "pending" }],
    ),
    [],
  );

  // Limit <= 0 or short query returns empty
  assert.deepEqual(
    rankDuplicateCandidates({ title: "短い" }, [{ id: "x", title: "短い", status: "pending" }]),
    [],
  );
  assert.deepEqual(
    rankDuplicateCandidates(
      { title: "月次請求書PDFのレイアウト修正" },
      [{ id: "x", title: "月次請求書PDFのレイアウト修正", status: "pending" }],
      { limit: 0 },
    ),
    [],
  );
});

test("DB/API: AI 拒否・入力検証・他ボード/共有境界・提案から重複まとめ統合までの一連シナリオ", async (t) => {
  const { db, sharedProj, privateProj, editorOwnProj } = await setupFixture(t);

  // AI actor is forbidden (403)
  await assert.rejects(
    () => suggestDuplicates(db, aiA1, { title: "月次請求書PDFのレイアウト修正" }),
    (err: { status?: number }) => err.status === 403,
  );

  // Input validation (400)
  await assert.rejects(
    () => suggestDuplicates(db, ownerA, { title: "a".repeat(161) }),
    (err: { status?: number }) => err.status === 400,
  );
  await assert.rejects(
    () => suggestDuplicates(db, ownerA, { title: "請求書出力", description: "a".repeat(10001) }),
    (err: { status?: number }) => err.status === 400,
  );
  await assert.rejects(
    () => suggestDuplicates(db, ownerA, { title: "請求書出力", onlyRepresentatives: "yes" as unknown as boolean }),
    (err: { status?: number }) => err.status === 400,
  );
  await assert.rejects(
    () => suggestDuplicates(db, ownerA, { title: "請求書出力", extraField: true } as unknown as Record<string, unknown>),
    (err: { status?: number }) => err.status === 400,
  );

  // Seed tasks across owner private, shared project, and outsider board
  const sharedTask1 = await saveRequest(db, ownerA, {
    requestId: randomUUID(),
    title: "月次請求書PDFのレイアウト崩れを修正",
    description: "合計金額の行が改ページで切れる問題を修正する",
    projectId: sharedProj.id,
  });
  const sharedTask2 = await saveRequest(db, ownerA, {
    requestId: randomUUID(),
    title: "月次請求書PDFのレイアウト崩れ対応",
    description: "改ページ時の合計行の位置を調整する",
    projectId: sharedProj.id,
  });
  const privateTask = await saveRequest(db, ownerA, {
    requestId: randomUUID(),
    title: "月次請求書PDFのレイアウト崩れを修正",
    description: "非公開プロジェクト側の秘密メモ",
    projectId: privateProj.id,
  });
  const cancelledTask = await saveRequest(db, ownerA, {
    requestId: randomUUID(),
    title: "月次請求書PDFのレイアウト崩れ確認",
    projectId: sharedProj.id,
  });
  await controlTask(db, ownerA, cancelledTask.id, "cancel", { version: cancelledTask.version });

  const completedOwnerTask = await saveRequest(db, ownerA, {
    requestId: randomUUID(),
    title: "月次請求書PDFのレイアウト検証",
    assignedToOwner: true,
    projectId: privateProj.id,
  });
  await completeOwnTask(db, ownerA, completedOwnerTask.id, {
    assignmentVersion: completedOwnerTask.assignmentVersion,
    message: "確認済み",
  });

  await saveRequest(db, userOutsider, {
    requestId: randomUUID(),
    title: "月次請求書PDFのレイアウト崩れを修正",
    description: "別ボードのタスク",
  });

  // Short query returns empty without error
  const shortRes = await suggestDuplicates(db, ownerA, { title: "請求書" });
  assert.deepEqual(shortRes.suggestions, []);

  // Owner sees only own board tasks (never outsider), capped at 3
  const ownerRes = await suggestDuplicates(db, ownerA, {
    title: "月次請求書PDFのレイアウト崩れを修正",
    projectId: sharedProj.id,
  });
  assert.equal(ownerRes.suggestions.length, 3);
  assert.equal(ownerRes.suggestions[0]!.id, sharedTask1.id);
  assert.ok(!ownerRes.suggestions.some((s) => s.title === "月次請求書PDFのレイアウト崩れを修正" && s.projectId === null));

  // Shared editor & viewer querying sharedProj see ONLY sharedProj tasks, NEVER owner's privateProj task
  for (const actor of [userEditor, userViewer]) {
    const sharedRes = await suggestDuplicates(db, actor, {
      title: "月次請求書PDFのレイアウト崩れを修正",
      projectId: sharedProj.id,
    });
    assert.ok(sharedRes.suggestions.length >= 2);
    assert.ok(sharedRes.suggestions.every((s) => s.projectId === sharedProj.id));
    assert.ok(!sharedRes.suggestions.some((s) => s.id === privateTask.id));
  }

  // Editor passing excludeTaskId on shared project scopes to shared project and excludes self
  const scopedByExclude = await suggestDuplicates(db, userEditor, {
    title: sharedTask2.title,
    excludeTaskId: sharedTask2.id,
    onlyRepresentatives: true,
  });
  assert.ok(scopedByExclude.suggestions.some((s) => s.id === sharedTask1.id));
  assert.ok(!scopedByExclude.suggestions.some((s) => s.id === sharedTask2.id));
  assert.ok(!scopedByExclude.suggestions.some((s) => s.id === privateTask.id));

  // Cross-board mismatch between excludeTaskId (shared b1) and projectId (editor's own b2) -> 403
  await assert.rejects(
    () =>
      suggestDuplicates(db, userEditor, {
        title: "月次請求書PDFのレイアウト崩れを修正",
        excludeTaskId: sharedTask2.id,
        projectId: editorOwnProj.id,
      }),
    (err: { status?: number }) => err.status === 403,
  );

  // Reverse cross-board mismatch: own-board excludeTaskId (b2, scopedProjectId=undefined) + shared projectId (b1) -> 403
  const editorOwnTask = await saveRequest(db, userEditor, {
    requestId: randomUUID(),
    title: "編集者個人の作業メモ",
    projectId: editorOwnProj.id,
  });
  await assert.rejects(
    () =>
      suggestDuplicates(db, userEditor, {
        title: "月次請求書PDFのレイアウト崩れを修正",
        excludeTaskId: editorOwnTask.id,
        projectId: sharedProj.id,
      }),
    (err: { status?: number }) => err.status === 403,
  );

  // Same-board cross-shared-project mismatch: excludeTaskId in sharedProj (b1) + projectId in sharedProj2 (b1) -> 403
  const sharedProj2 = await saveProject(db, ownerA, { name: "共有プロジェクト2", color: "#7c3aed" });
  const link2 = await createInviteLink(
    db,
    ownerA,
    sharedProj2.id,
    { role: "editor", expiresInDays: 7 },
    { origin: ORIGIN },
  );
  await acceptInviteToken(
    db,
    userEditor,
    { token: link2.url.split("/invite/")[1]! },
    { email: "editor@example.test", emailVerified: true },
  );
  await assert.rejects(
    () =>
      suggestDuplicates(db, userEditor, {
        title: "月次請求書PDFのレイアウト崩れを修正",
        excludeTaskId: sharedTask2.id,
        projectId: sharedProj2.id,
      }),
    (err: { status?: number }) => err.status === 403,
  );

  // Outsider specifying non-member projectId or excludeTaskId -> 404
  await assert.rejects(
    () =>
      suggestDuplicates(db, userOutsider, {
        title: "月次請求書PDFのレイアウト崩れを修正",
        projectId: sharedProj.id,
      }),
    (err: { status?: number }) => err.status === 404,
  );
  await assert.rejects(
    () =>
      suggestDuplicates(db, userOutsider, {
        title: "月次請求書PDFのレイアウト崩れを修正",
        excludeTaskId: sharedTask1.id,
      }),
    (err: { status?: number }) => err.status === 404,
  );

  // Scenario: suggest representative -> saveDuplicate -> merged task is excluded when onlyRepresentatives=true
  await saveDuplicate(db, ownerA, sharedTask2.id, {
    representativeId: sharedTask1.id,
    version: 0,
  });
  const afterMerge = await suggestDuplicates(db, userEditor, {
    title: "月次請求書PDFのレイアウト崩れ対応",
    projectId: sharedProj.id,
    onlyRepresentatives: true,
  });
  assert.ok(afterMerge.suggestions.some((s) => s.id === sharedTask1.id));
  assert.ok(!afterMerge.suggestions.some((s) => s.id === sharedTask2.id));
});
