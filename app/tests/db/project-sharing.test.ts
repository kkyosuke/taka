import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { migrateDomain } from "../../scripts/domain.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import { listAttachments, readAttachment } from "../../src/server/attachments/service.ts";
import type { Mail } from "../../src/server/notifications/delivery.ts";
import { listSchedules, saveSchedule } from "../../src/server/schedules/service.ts";
import {
  getInstructions,
  listInstructionHistory,
  listInstructionSummary,
  updateInstructions,
} from "../../src/server/tasks/instructions.ts";
import { boardPlanOverview, updateBoardPlan } from "../../src/server/plans/service.ts";
import { saveProject } from "../../src/server/tasks/projects.ts";
import {
  boardSnapshot,
  listProjects,
  listTasks,
  ownerTaskDetail,
  recordEvent,
  saveRequest,
  searchHistory,
  writeTask,
} from "../../src/server/tasks/service.ts";
import {
  acceptInviteToken,
  createEmailInvitation,
  createInviteLink,
  getProjectSharing,
  inspectInviteToken,
  leaveProject,
  removeMember,
  revokeEmailInvitation,
  revokeInviteLink,
  updateMemberRole,
} from "../../src/server/tasks/sharing.ts";
import { saveDuplicate } from "../../src/server/tasks/duplicates.ts";
import { proposeFollowup } from "../../src/server/tasks/followups.ts";
import { TaskError } from "../../src/server/tasks/validation.ts";
import { isAllowedInviteNext } from "../../src/shared/routes.ts";
import {
  canEditProjectTasks,
  canManageProject,
  canReadProject,
  isProjectMemberRole,
  isValidInviteToken,
} from "../../src/shared/sharing.ts";

const ownerA = { boardId: "b1", userId: "u1" };
const userB = { boardId: "b2", userId: "u2" };
const userC = { boardId: "b3", userId: "u3" };
const aiA = { boardId: "b1", agentId: "a1" };
const ORIGIN = "https://taka.example.test";

function fixture(t: TestContext) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec(`
    CREATE TABLE session(userId TEXT);
    CREATE TABLE user(
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL DEFAULT 'User',
      email TEXT NOT NULL,
      emailVerified INTEGER NOT NULL DEFAULT 1,
      createdAt TEXT NOT NULL DEFAULT '2026-01-01T00:00:00.000Z'
    );
    INSERT INTO user(id,name,email,emailVerified) VALUES
      ('u1','アリス','alice@example.test',1),
      ('u2','ボブ','bob@example.test',1),
      ('u3','キャロル','carol@example.test',1);
  `);
  migrateDomain(sqlite);
  sqlite.exec(`
    INSERT INTO board VALUES('b1','u1',0),('b2','u2',0),('b3','u3',0);
    INSERT INTO agent(id,board_id,name,created_at) VALUES('a1','b1','AI-A',0);
  `);
  const db = localDatabase(sqlite);
  return { sqlite, db };
}

test("共有ロール定数と招待トークン・リダイレクト検証の正本", () => {
  assert.equal(isProjectMemberRole("admin"), true);
  assert.equal(isProjectMemberRole("editor"), true);
  assert.equal(isProjectMemberRole("viewer"), true);
  assert.equal(isProjectMemberRole("owner"), false);
  assert.equal(canReadProject("viewer"), true);
  assert.equal(canEditProjectTasks("viewer"), false);
  assert.equal(canEditProjectTasks("editor"), true);
  assert.equal(canManageProject("editor"), false);
  assert.equal(canManageProject("admin"), true);
  assert.equal(canManageProject("owner"), true);

  const validToken = "lnk_" + "A".repeat(43);
  assert.equal(isValidInviteToken(validToken), true);
  assert.equal(isValidInviteToken("bad_" + "A".repeat(43)), false);
  assert.equal(isValidInviteToken("inv_short"), false);
  assert.equal(isValidInviteToken("lnk_" + "A".repeat(31)), false);
  assert.equal(isAllowedInviteNext(`/invite/${validToken}`), true);
  assert.equal(isAllowedInviteNext(`/invite/${validToken}?next=//evil.example`), false);
  assert.equal(isAllowedInviteNext("//evil.example"), false);
});

test("メール招待の発行・送信・検証・承諾・取消・境界条件", async (t) => {
  const { db, sqlite } = fixture(t);
  const project = await saveProject(db, ownerA, { name: "共有企画", color: "#205bda" });
  const sentMails: Mail[] = [];
  const now = new Date("2026-06-01T00:00:00.000Z");

  // Reject inviting owner or reserved password domain
  await assert.rejects(
    () =>
      createEmailInvitation(
        db,
        ownerA,
        project.id,
        { email: "alice@example.test", role: "editor" },
        { origin: ORIGIN, now },
      ),
    (err: unknown) => err instanceof TaskError && err.status === 409,
  );
  await assert.rejects(
    () =>
      createEmailInvitation(
        db,
        ownerA,
        project.id,
        { email: "passuser@id.taka.invalid", role: "editor" },
        { origin: ORIGIN, now },
      ),
    (err: unknown) => err instanceof TaskError && err.status === 400,
  );

  // Create valid email invitation
  const created = await createEmailInvitation(
    db,
    ownerA,
    project.id,
    { email: "BOB@example.test", role: "editor", expiresInDays: 7 },
    {
      origin: ORIGIN,
      now,
      sendMail: async (mail) => {
        sentMails.push(mail);
      },
    },
  );
  assert.equal(created.email, "bob@example.test");
  assert.equal(created.role, "editor");
  assert.equal(created.mailSent, true);
  assert.equal(sentMails.length, 1);
  assert.ok(sentMails[0]!.text.includes(created.inviteUrl));
  const token = created.inviteUrl.split("/invite/")[1]!;
  assert.ok(token.startsWith("inv_"));

  // Token is stored hashed, never plaintext
  const storedHash = sqlite
    .prepare("SELECT token_hash FROM project_invitation WHERE id = ?")
    .get(created.id) as { token_hash: string };
  assert.notEqual(storedHash.token_hash, token);
  assert.equal(storedHash.token_hash.length, 64);

  // Duplicate active invite for same email is rejected
  await assert.rejects(
    () =>
      createEmailInvitation(
        db,
        ownerA,
        project.id,
        { email: "bob@example.test", role: "viewer" },
        { origin: ORIGIN, now },
      ),
    (err: unknown) => err instanceof TaskError && err.status === 409,
  );

  // Email mismatch and unverified email are rejected
  const mismatchInspection = await inspectInviteToken(
    db,
    token,
    { id: "u3", email: "carol@example.test", emailVerified: true },
    now,
  );
  assert.equal(mismatchInspection.status, "email_mismatch");
  await assert.rejects(
    () =>
      acceptInviteToken(
        db,
        userC,
        { token },
        { email: "carol@example.test", emailVerified: true },
        now,
      ),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
  await assert.rejects(
    () =>
      acceptInviteToken(
        db,
        userB,
        { token },
        { email: "bob@example.test", emailVerified: false },
        now,
      ),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );

  // Expired invite cannot be accepted
  const afterExpiry = new Date(now.getTime() + 8 * 86_400_000);
  assert.equal(
    (await inspectInviteToken(db, token, { id: "u2", email: "bob@example.test" }, afterExpiry))
      .status,
    "expired",
  );
  await assert.rejects(
    () =>
      acceptInviteToken(
        db,
        userB,
        { token },
        { email: "bob@example.test", emailVerified: true },
        afterExpiry,
      ),
    (err: unknown) => err instanceof TaskError && err.status === 410,
  );

  // Valid acceptance succeeds once, second acceptance fails
  const accepted = await acceptInviteToken(
    db,
    userB,
    { token },
    { email: "bob@example.test", emailVerified: true },
    now,
  );
  assert.deepEqual(accepted, { projectId: project.id, role: "editor" });
  await assert.rejects(
    () =>
      acceptInviteToken(
        db,
        userB,
        { token },
        { email: "bob@example.test", emailVerified: true },
        now,
      ),
    (err: unknown) => err instanceof TaskError && err.status === 409,
  );

  // Revoke flow for another invitation
  const inv2 = await createEmailInvitation(
    db,
    ownerA,
    project.id,
    { email: "carol@example.test", role: "viewer" },
    { origin: ORIGIN, now },
  );
  const token2 = inv2.inviteUrl.split("/invite/")[1]!;
  await revokeEmailInvitation(db, ownerA, project.id, inv2.id, now);
  assert.equal((await inspectInviteToken(db, token2, null, now)).status, "revoked");
  await assert.rejects(
    () =>
      acceptInviteToken(
        db,
        userC,
        { token: token2 },
        { email: "carol@example.test", emailVerified: true },
        now,
      ),
    (err: unknown) => err instanceof TaskError && err.status === 404,
  );
});

test("招待リンクの上限・同時承諾・失効・ロール管理・自主退出のシナリオ", async (t) => {
  const { db, sqlite } = fixture(t);
  const project = await saveProject(db, ownerA, { name: "チーム開発", color: "#0f766e" });
  const now = new Date("2026-06-01T00:00:00.000Z");

  // Single-use invite link with admin role
  const link = await createInviteLink(
    db,
    ownerA,
    project.id,
    { role: "admin", expiresInDays: 7, maxUses: 1 },
    { origin: ORIGIN, now },
  );
  const token = link.url.split("/invite/")[1]!;
  assert.ok(token.startsWith("lnk_"));

  // Owner cannot accept their own invite link
  await assert.rejects(
    () =>
      acceptInviteToken(
        db,
        ownerA,
        { token },
        { email: "alice@example.test", emailVerified: true },
        now,
      ),
    (err: unknown) => err instanceof TaskError && err.status === 409,
  );

  // User B joins using the 1-use link -> link is now exhausted for User C
  const joinedB = await acceptInviteToken(
    db,
    userB,
    { token },
    { email: "bob@example.test", emailVerified: true },
    now,
  );
  assert.equal(joinedB.role, "admin");
  assert.equal((await inspectInviteToken(db, token, null, now)).status, "used");
  await assert.rejects(
    () =>
      acceptInviteToken(
        db,
        userC,
        { token },
        { email: "carol@example.test", emailVerified: true },
        now,
      ),
    (err: unknown) =>
      err instanceof TaskError &&
      err.status === 409 &&
      err.message.includes("利用回数の上限に達しています"),
  );

  // Simulated race: link hits maxUses=1 between pre-check SELECT and atomic UPDATE batch
  const raceLink = await createInviteLink(
    db,
    ownerA,
    project.id,
    { role: "viewer", expiresInDays: 3, maxUses: 1 },
    { origin: ORIGIN, now },
  );
  const raceToken = raceLink.url.split("/invite/")[1]!;
  let raced = false;
  const racingDb = new Proxy(db, {
    get(target, prop, receiver) {
      if (prop === "batch") {
        return (...args: Parameters<typeof db.batch>) => {
          if (!raced) {
            raced = true;
            sqlite
              .prepare("UPDATE project_invite_link SET use_count = 1 WHERE id = ?")
              .run(raceLink.id);
          }
          return target.batch(...args);
        };
      }
      return Reflect.get(target, prop, receiver);
    },
  });
  await assert.rejects(
    () =>
      acceptInviteToken(
        racingDb,
        userC,
        { token: raceToken },
        { email: "carol@example.test", emailVerified: true },
        now,
      ),
    (err: unknown) =>
      err instanceof TaskError &&
      err.status === 409 &&
      err.message.includes("上限に達したか"),
  );

  // Admin B can invite User C as viewer
  const link2 = await createInviteLink(
    db,
    userB,
    project.id,
    { role: "viewer", expiresInDays: 3, maxUses: 5 },
    { origin: ORIGIN, now },
  );
  const token2 = link2.url.split("/invite/")[1]!;
  await acceptInviteToken(
    db,
    userC,
    { token: token2 },
    { email: "carol@example.test", emailVerified: true },
    now,
  );

  // Viewer C cannot manage sharing, create links, or change roles
  await assert.rejects(
    () => createInviteLink(db, userC, project.id, { role: "viewer" }, { origin: ORIGIN, now }),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
  await assert.rejects(
    () => updateMemberRole(db, userC, project.id, "u2", { role: "viewer" }, now),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
  const viewerSharing = await getProjectSharing(db, userC, project.id, now);
  assert.equal(viewerSharing.canManage, false);
  assert.deepEqual(viewerSharing.invitations, []);
  assert.deepEqual(viewerSharing.inviteLinks, []);
  assert.equal("email" in viewerSharing.owner, false);

  // Admin B cannot change or remove Owner A, nor change own role
  await assert.rejects(
    () => updateMemberRole(db, userB, project.id, "u1", { role: "viewer" }, now),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
  await assert.rejects(
    () => removeMember(db, userB, project.id, "u1"),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );
  await assert.rejects(
    () => updateMemberRole(db, userB, project.id, "u2", { role: "viewer" }, now),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );

  // Admin B upgrades C to editor, then revokes link2
  const updated = await updateMemberRole(db, userB, project.id, "u3", { role: "editor" }, now);
  assert.equal(updated.role, "editor");
  await revokeInviteLink(db, userB, project.id, link2.id, now);
  assert.equal((await inspectInviteToken(db, token2, null, now)).status, "revoked");

  // Owner A removes C, Admin B leaves voluntarily, Owner A cannot leave
  await removeMember(db, ownerA, project.id, "u3");
  await leaveProject(db, userB, project.id);
  await assert.rejects(
    () => leaveProject(db, ownerA, project.id),
    (err: unknown) => err instanceof TaskError && err.status === 403,
  );

  const afterLeave = await getProjectSharing(db, ownerA, project.id, now);
  assert.equal(afterLeave.members.length, 0);
  // B and C can no longer view sharing settings
  await assert.rejects(
    () => getProjectSharing(db, userB, project.id, now),
    (err: unknown) => err instanceof TaskError && err.status === 404,
  );
});

test("横断閲覧とプロジェクト境界の厳格分離（他プロジェクト・未分類・依存先・ボード全体指示を漏らさない）", async (t) => {
  const { db, sqlite } = fixture(t);
  const sharedProj = await saveProject(db, ownerA, {
    name: "公開対象プロジェクト",
    color: "#205bda",
    defaults: { agentId: "a1", icon: null, instructions: "共有プロジェクトのルール" },
  });
  const privateProj = await saveProject(db, ownerA, {
    name: "非公開プロジェクト",
    color: "#c026d3",
    defaults: { agentId: null, icon: null, instructions: "社外秘ルール" },
  });
  await updateInstructions(db, ownerA, {
    version: 2,
    hook: "on_claim",
    instructions: "アリス個人のボード全体ルール（非公開）",
  });

  // Seed tasks across shared, private, and untagged scopes
  const privatePre = await saveRequest(db, ownerA, {
    title: "非公開の先行タスク",
    description: "秘密の前提作業",
    projectId: privateProj.id,
    requestId: crypto.randomUUID(),
  });
  const untagged = await saveRequest(db, ownerA, {
    title: "未分類の個人タスク",
    description: "見せてはいけない",
    requestId: crypto.randomUUID(),
  });
  const sharedRoot = await saveRequest(db, ownerA, {
    title: "共有タスク親",
    description: "共有の説明",
    projectId: sharedProj.id,
    requestId: crypto.randomUUID(),
  });
  const sharedBlocked = await saveRequest(db, ownerA, {
    title: "非公開依存ありの共有タスク",
    description: "依存先は非公開プロジェクト",
    projectId: sharedProj.id,
    dependencyIds: [privatePre.id],
    requestId: crypto.randomUUID(),
  });
  const sharedChild = await saveRequest(db, ownerA, {
    title: "共有タスク子",
    description: "共有の子タスク",
    projectId: sharedProj.id,
    parentId: sharedRoot.id,
    requestId: crypto.randomUUID(),
  });
  // External child attached to sharedRoot under privateProj must NOT leak
  const privateChild = await saveRequest(db, ownerA, {
    title: "非公開プロジェクトの子タスク",
    description: "漏れてはいけない子",
    projectId: privateProj.id,
    parentId: sharedRoot.id,
    requestId: crypto.randomUUID(),
  });
  // Duplicate group linking sharedChild -> privatePre must NOT leak representative
  await saveDuplicate(db, ownerA, sharedChild.id, {
    representativeId: privatePre.id,
    version: 0,
  });
  // Start sharedRoot & add progress + question + attachment + followup
  await recordEvent(db, aiA, sharedRoot.id, "claim", { assignedOnly: false });
  await recordEvent(db, aiA, sharedRoot.id, "progress", {
    version: 1,
    message: "共有検索キーワードXYZで進捗報告",
  });
  await recordEvent(db, aiA, sharedRoot.id, "questions", {
    version: 2,
    message: "共有タスクの質問です",
  });
  await proposeFollowup(db, aiA, sharedRoot.id, {
    title: "次の対応案",
    description: "詳細",
    reason: "理由",
  });
  const attId = crypto.randomUUID();
  sqlite
    .prepare(
      `INSERT INTO task_attachment(id,board_id,task_id,shared,submitted_by,submitted_at,name,media,size,preview)
       VALUES (?,'b1',?,1,'a1',1000,'preview.html','text/html',3,'YWJj')`,
    )
    .run(attId, sharedRoot.id);
  const privAttId = crypto.randomUUID();
  sqlite
    .prepare(
      `INSERT INTO task_attachment(id,board_id,task_id,shared,submitted_by,submitted_at,name,media,size,preview)
       VALUES (?,'b1',?,1,'a1',1000,'secret.html','text/html',3,'YWJj')`,
    )
    .run(privAttId, privatePre.id);

  // Seed one schedule in sharedProj and one in privateProj
  const now = new Date("2026-06-01T00:00:00.000Z");
  await saveSchedule(
    db,
    aiA,
    {
      title: "共有の定期予定",
      project_id: sharedProj.id,
      brief: { goal: "目的", work: "作業", done: "完了" },
      time_zone: "Asia/Tokyo",
      rule: { frequency: "daily", hour: 9, minute: 0 },
    },
    now,
  );
  await saveSchedule(
    db,
    aiA,
    {
      title: "非公開の定期予定",
      project_id: privateProj.id,
      brief: { goal: "目的", work: "作業", done: "完了" },
      time_zone: "Asia/Tokyo",
      rule: { frequency: "daily", hour: 10, minute: 0 },
    },
    now,
  );

  // User B joins sharedProj as viewer via invite link
  const link = await createInviteLink(
    db,
    ownerA,
    sharedProj.id,
    { role: "viewer" },
    { origin: ORIGIN, now },
  );
  const token = link.url.split("/invite/")[1]!;
  await acceptInviteToken(
    db,
    userB,
    { token },
    { email: "bob@example.test", emailVerified: true },
    now,
  );

  // 1. listProjects includes sharedProj with metadata, never privateProj
  const projectsB = await listProjects(db, userB);
  assert.equal(projectsB.length, 1);
  assert.equal(projectsB[0]!.id, sharedProj.id);
  assert.equal("shared" in projectsB[0]! && projectsB[0]!.shared, true);
  assert.equal("role" in projectsB[0]! && projectsB[0]!.role, "viewer");
  assert.equal("ownerName" in projectsB[0]! && projectsB[0]!.ownerName, "アリス");

  // 2. listTasks & boardSnapshot include ONLY sharedProj tasks and mask external links
  const tasksB = await listTasks(db, userB, new URLSearchParams());
  const taskIdsB = tasksB.map((item) => item.id);
  assert.ok(taskIdsB.includes(sharedRoot.id));
  assert.ok(taskIdsB.includes(sharedBlocked.id));
  assert.ok(taskIdsB.includes(sharedChild.id));
  assert.equal(taskIdsB.includes(privatePre.id), false);
  assert.equal(taskIdsB.includes(untagged.id), false);
  assert.equal(taskIdsB.includes(privateChild.id), false);

  const rootInList = tasksB.find((item) => item.id === sharedRoot.id)!;
  assert.equal(rootInList.sharedProject, true);
  assert.equal(rootInList.canEdit, false);
  assert.equal(rootInList.canReply, false);
  assert.deepEqual(rootInList.childIds, [sharedChild.id]);

  const blockedInList = tasksB.find((item) => item.id === sharedBlocked.id)!;
  assert.deepEqual(blockedInList.dependencyIds, []);
  assert.deepEqual(blockedInList.blockedBy, []);
  assert.equal(blockedInList.hasPrivateBlocker, true);

  const snapB = await boardSnapshot(db, userB);
  assert.equal(snapB.projects.length, 1);
  assert.equal(snapB.schedules.length, 1);
  assert.equal(snapB.schedules[0]!.title, "共有の定期予定");
  assert.equal(snapB.schedules[0]!.sharedProject, true);
  assert.equal(snapB.schedules[0]!.canEdit, false);
  assert.ok(snapB.sharedAgents.some((a) => a.id === "a1" && a.name === "AI-A"));

  // 3. ownerTaskDetail works for shared tasks & masks external links/duplicates, denies private tasks
  const detailRoot = await ownerTaskDetail(db, userB, sharedRoot.id);
  assert.equal(detailRoot.sharedProject, true);
  assert.equal(detailRoot.canEdit, false);
  assert.deepEqual(detailRoot.childIds, [sharedChild.id]);
  assert.deepEqual(detailRoot.handoffCandidates, []);

  const detailBlocked = await ownerTaskDetail(db, userB, sharedBlocked.id);
  assert.deepEqual(detailBlocked.dependencyIds, []);
  assert.deepEqual(detailBlocked.blockedBy, []);
  assert.equal(detailBlocked.hasPrivateBlocker, true);

  const detailChild = await ownerTaskDetail(db, userB, sharedChild.id);
  assert.equal(detailChild.parentId, sharedRoot.id);
  assert.equal(detailChild.duplicateGroup.representative, null);
  assert.equal(detailChild.duplicateGroup.representativeId, null);

  await assert.rejects(
    () => ownerTaskDetail(db, userB, privatePre.id),
    (err: unknown) => err instanceof TaskError && err.status === 404,
  );
  await assert.rejects(
    () => ownerTaskDetail(db, userB, untagged.id),
    (err: unknown) => err instanceof TaskError && err.status === 404,
  );

  // 4. History search finds shared task, never private tasks
  const searchHits = await searchHistory(db, userB, { q: "共有検索キーワードXYZ" });
  assert.deepEqual(searchHits, [sharedRoot.id]);

  // 5. Attachments can be listed & read on shared task, denied on private task
  const atts = await listAttachments(db, userB, sharedRoot.id, null);
  assert.equal(atts.attachments.length, 1);
  assert.equal(atts.attachments[0]!.id, attId);
  const blob = await readAttachment(db, userB, sharedRoot.id, attId, {} as never);
  assert.equal(blob.media, "text/html");
  await assert.rejects(
    () => listAttachments(db, userB, privatePre.id, null),
    (err: unknown) => err instanceof TaskError && err.status === 404,
  );
  await assert.rejects(
    () => readAttachment(db, userB, privatePre.id, privAttId, {} as never),
    (err: unknown) => err instanceof TaskError && err.status === 404,
  );

  // 6. Instructions read returns shared project's own rules without exposing owner's board-wide rules
  const summary = await listInstructionSummary(db, userB, { project_id: sharedProj.id });
  assert.equal(summary.project_id, sharedProj.id);
  assert.equal(summary.hooks.every((h) => !h.board_configured), true);
  const readRule = await getInstructions(db, userB, {
    project_id: sharedProj.id,
    hook: "on_claim",
  });
  assert.equal(readRule.instructions, "共有プロジェクトのルール");
  assert.equal(readRule.board_instructions, "");
  assert.equal(readRule.can_update, false);
  const hist = await listInstructionHistory(db, userB, {
    project_id: sharedProj.id,
    hook: "on_claim",
  });
  assert.ok(hist.history.length >= 1);
  await assert.rejects(
    () => getInstructions(db, userB, { project_id: privateProj.id, hook: "on_claim" }),
    (err: unknown) => err instanceof TaskError && err.status === 404,
  );

  // 7. Schedules list returns only shared project's schedules
  const schedulesB = await listSchedules(db, userB);
  assert.equal(schedulesB.length, 1);
  assert.equal(schedulesB[0]!.title, "共有の定期予定");

  // 8. Owner restriction immediately cuts off shared member access
  sqlite
    .prepare("INSERT INTO user_restriction(user_id,kind,reason,since) VALUES ('u1','suspended','test',1)")
    .run();
  assert.deepEqual(await listProjects(db, userB), []);
  assert.deepEqual(await listTasks(db, userB, new URLSearchParams()), []);
  await assert.rejects(
    () => ownerTaskDetail(db, userB, sharedRoot.id),
    (err: unknown) => err instanceof TaskError && err.status === 404,
  );
  // Restore owner & verify archived project cuts off access
  sqlite.prepare("DELETE FROM user_restriction WHERE user_id = 'u1'").run();
  sqlite
    .prepare("UPDATE project SET archived_at = 999 WHERE id = ?")
    .run(sharedProj.id);
  assert.deepEqual(await listProjects(db, userB), []);
  assert.deepEqual(await listTasks(db, userB, new URLSearchParams()), []);
  await assert.rejects(
    () => ownerTaskDetail(db, userB, sharedRoot.id),
    (err: unknown) => err instanceof TaskError && err.status === 404,
  );
});

test("共有プロジェクト参加時の主要クエリも task 全件スキャンを行わない", async (t) => {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec(`
    CREATE TABLE session(userId TEXT);
    CREATE TABLE user(
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL DEFAULT 'User',
      email TEXT NOT NULL,
      emailVerified INTEGER NOT NULL DEFAULT 1,
      createdAt TEXT NOT NULL DEFAULT '2026-01-01T00:00:00.000Z'
    );
    INSERT INTO user(id,name,email,emailVerified) VALUES
      ('u1','A','a@example.test',1),
      ('u2','B','b@example.test',1);
  `);
  migrateDomain(sqlite);
  sqlite.exec(`
    INSERT INTO board VALUES('b1','u1',0),('b2','u2',0);
    INSERT INTO agent(id,board_id,name,created_at) VALUES('a1','b1','AI-A',0);
  `);

  const captured: { sql: string; plan: string[] }[] = [];
  const rawPrepare = sqlite.prepare.bind(sqlite);
  const proxy = new Proxy(sqlite, {
    get(target, prop, receiver) {
      if (prop === "prepare") {
        return (sql: string) => {
          const stmt = rawPrepare(sql);
          if (/^\s*(?:SELECT|WITH|UPDATE)\b/i.test(sql) && !/^\s*EXPLAIN\b/i.test(sql)) {
            const planRows = rawPrepare("EXPLAIN QUERY PLAN " + sql).all() as { detail: string }[];
            captured.push({ sql, plan: planRows.map((row) => row.detail) });
          }
          return stmt;
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const db = localDatabase(proxy);
  const proj = await saveProject(db, ownerA, { name: "共有計測", color: "#205bda" });
  await writeTask(db, aiA, { title: "共有タスク", projectId: proj.id });
  const link = await createInviteLink(db, ownerA, proj.id, { role: "viewer" }, { origin: ORIGIN });
  await acceptInviteToken(
    db,
    userB,
    { token: link.url.split("/invite/")[1]! },
    { email: "b@example.test", emailVerified: true },
  );

  const start = captured.length;
  const snap = await boardSnapshot(db, userB);
  assert.equal(snap.tasks.length, 1);
  const plans = captured
    .slice(start)
    .map((q) => q.plan.join("\n"))
    .join("\n---\n");
  assert.doesNotMatch(plans, /\bSCAN (?:t|task)\b/, plans);
});

test("共有プロジェクト数・共有メンバー数上限は所有者ボードのプランで判定し、参加側無制限・原子的承諾保護・ダウングレード保護を満たす", async (t) => {
  const { db, sqlite } = fixture(t);
  sqlite.exec(`
    INSERT INTO user(id,name,email,emailVerified) VALUES
      ('u4','デイブ','dave@example.test',1),
      ('u5','エリン','erin@example.test',1);
    INSERT INTO board VALUES('b4','u4',0),('b5','u5',0);
  `);
  const userD = { boardId: "b4", userId: "u4" };
  const userE = { boardId: "b5", userId: "u5" };
  const now = new Date("2026-07-01T00:00:00.000Z");

  const proj1 = await saveProject(db, ownerA, { name: "共有1号", color: "#205bda" });
  const proj2 = await saveProject(db, ownerA, { name: "共有2号", color: "#0f766e" });

  // Free initial state: 0/2 members, 0/1 shared projects, canInvite = true.
  const initialSharing = await getProjectSharing(db, ownerA, proj1.id, now);
  assert.deepEqual(initialSharing.limits, {
    planId: "free",
    planName: "無料",
    projectMembers: 0,
    projectMembersLimit: 2,
    sharedProjects: 0,
    sharedProjectsLimit: 1,
    canInvite: true,
  });

  // Add 2 members (u2 as admin, u3 as editor) -> reaches Free's 2-member & 1-shared-project limits.
  const invB = await createEmailInvitation(db, ownerA, proj1.id, { email: "bob@example.test", role: "admin" }, { origin: ORIGIN, now });
  await acceptInviteToken(db, userB, { token: invB.inviteUrl.split("/invite/")[1]! }, { email: "bob@example.test", emailVerified: true }, now);
  const invC = await createEmailInvitation(db, ownerA, proj1.id, { email: "carol@example.test", role: "editor" }, { origin: ORIGIN, now });
  await acceptInviteToken(db, userC, { token: invC.inviteUrl.split("/invite/")[1]! }, { email: "carol@example.test", emailVerified: true }, now);

  assert.equal((await boardPlanOverview(db, ownerA.boardId, now)).usage.sharedProjects, 1);
  const fullSharing = await getProjectSharing(db, ownerA, proj1.id, now);
  assert.deepEqual(fullSharing.limits, {
    planId: "free",
    planName: "無料",
    projectMembers: 2,
    projectMembersLimit: 2,
    sharedProjects: 1,
    sharedProjectsLimit: 1,
    canInvite: false,
  });

  // 3rd member on proj1 (email & link) rejected with 429.
  await assert.rejects(
    () => createEmailInvitation(db, ownerA, proj1.id, { email: "dave@example.test", role: "viewer" }, { origin: ORIGIN, now }),
    (err: unknown) => err instanceof TaskError && err.status === 429 && err.message.includes("2名"),
  );
  await assert.rejects(
    () => createInviteLink(db, ownerA, proj1.id, { role: "viewer" }, { origin: ORIGIN, now }),
    (err: unknown) => err instanceof TaskError && err.status === 429 && err.message.includes("2名"),
  );

  // Admin (u2) inviting on ownerA's Free project checks ownerA's board plan, even if u2's own board is Apex!
  await updateBoardPlan(db, userB, { planId: "apex" }, now);
  await assert.rejects(
    () => createEmailInvitation(db, userB, proj1.id, { email: "dave@example.test", role: "viewer" }, { origin: ORIGIN, now }),
    (err: unknown) => err instanceof TaskError && err.status === 429 && err.message.includes("プロジェクト所有者のプランの共有メンバー上限（2名）"),
  );

  // 2nd shared project on ownerA's Free board is blocked (email & link) with 429.
  const proj2Sharing = await getProjectSharing(db, ownerA, proj2.id, now);
  assert.equal(proj2Sharing.limits.canInvite, false);
  await assert.rejects(
    () => createEmailInvitation(db, ownerA, proj2.id, { email: "dave@example.test", role: "editor" }, { origin: ORIGIN, now }),
    (err: unknown) => err instanceof TaskError && err.status === 429 && err.message.includes("1件"),
  );
  await assert.rejects(
    () => createInviteLink(db, ownerA, proj2.id, { role: "editor" }, { origin: ORIGIN, now }),
    (err: unknown) => err instanceof TaskError && err.status === 429 && err.message.includes("1件"),
  );

  // Invitee plan independence: Free user u4 can join multiple projects owned by other boards without restriction.
  const b2p1 = await saveProject(db, userB, { name: "ApexPJ-1", color: "#205bda" });
  const b2p2 = await saveProject(db, userB, { name: "ApexPJ-2", color: "#0f766e" });
  const b3p1 = await saveProject(db, userC, { name: "FreePJ-C", color: "#b45309" });
  for (const [ownerActor, targetProj] of [[userB, b2p1], [userB, b2p2], [userC, b3p1]] as const) {
    const l = await createInviteLink(db, ownerActor, targetProj.id, { role: "editor" }, { origin: ORIGIN, now });
    await acceptInviteToken(db, userD, { token: l.url.split("/invite/")[1]! }, { email: "dave@example.test", emailVerified: true }, now);
  }
  assert.equal((await listProjects(db, userD)).length, 3);

  // Atomic acceptance guard: invites issued while ownerA is Pro cannot be accepted after downgrade to Free,
  // and neither accepted_at nor use_count is consumed when rejected with 429.
  await updateBoardPlan(db, ownerA, { planId: "pro" }, now);
  const proEmailInv1 = await createEmailInvitation(db, ownerA, proj1.id, { email: "dave@example.test", role: "viewer" }, { origin: ORIGIN, now });
  const proLink1 = await createInviteLink(db, ownerA, proj1.id, { role: "viewer", maxUses: 3 }, { origin: ORIGIN, now });
  const proEmailInv2 = await createEmailInvitation(db, ownerA, proj2.id, { email: "dave@example.test", role: "editor" }, { origin: ORIGIN, now });

  await updateBoardPlan(db, ownerA, { planId: "free" }, now);
  await assert.rejects(
    () => acceptInviteToken(db, userD, { token: proEmailInv1.inviteUrl.split("/invite/")[1]! }, { email: "dave@example.test", emailVerified: true }, now),
    (err: unknown) => err instanceof TaskError && err.status === 429,
  );
  await assert.rejects(
    () => acceptInviteToken(db, userE, { token: proLink1.url.split("/invite/")[1]! }, { email: "erin@example.test", emailVerified: true }, now),
    (err: unknown) => err instanceof TaskError && err.status === 429,
  );
  await assert.rejects(
    () => acceptInviteToken(db, userD, { token: proEmailInv2.inviteUrl.split("/invite/")[1]! }, { email: "dave@example.test", emailVerified: true }, now),
    (err: unknown) => err instanceof TaskError && err.status === 429,
  );
  const inv1Row = sqlite.prepare("SELECT accepted_at FROM project_invitation WHERE id = ?").get(proEmailInv1.id) as { accepted_at: number | null };
  const inv2Row = sqlite.prepare("SELECT accepted_at FROM project_invitation WHERE id = ?").get(proEmailInv2.id) as { accepted_at: number | null };
  const link1Row = sqlite.prepare("SELECT use_count FROM project_invite_link WHERE id = ?").get(proLink1.id) as { use_count: number };
  assert.equal(inv1Row.accepted_at, null);
  assert.equal(inv2Row.accepted_at, null);
  assert.equal(link1Row.use_count, 0);

  // Downgrade protection: upgrade to Pro, grow to 3 members on proj1 & 2 shared projects, then downgrade to Free.
  await updateBoardPlan(db, ownerA, { planId: "pro" }, now);
  await acceptInviteToken(db, userD, { token: proEmailInv1.inviteUrl.split("/invite/")[1]! }, { email: "dave@example.test", emailVerified: true }, now);
  await acceptInviteToken(db, userD, { token: proEmailInv2.inviteUrl.split("/invite/")[1]! }, { email: "dave@example.test", emailVerified: true }, now);
  assert.equal((await boardPlanOverview(db, ownerA.boardId, now)).usage.sharedProjects, 2);

  await updateBoardPlan(db, ownerA, { planId: "free" }, now);
  // Existing shared projects remain readable/editable; role change, removal, and leaving remain allowed.
  const createdOnOverLimit = await saveRequest(db, userD, { title: "ダウングレード後でも作業可能", projectId: proj2.id, requestId: crypto.randomUUID() });
  assert.ok(createdOnOverLimit.id);
  await updateMemberRole(db, ownerA, proj1.id, "u3", { role: "viewer" }, now);
  await removeMember(db, ownerA, proj1.id, "u4", now); // proj1: 3 -> 2
  await removeMember(db, ownerA, proj1.id, "u2", now); // proj1: 2 -> 1
  await leaveProject(db, userD, proj2.id, now); // proj2: 1 -> 0 (sharedProjects: 2 -> 1)
  assert.equal((await boardPlanOverview(db, ownerA.boardId, now)).usage.sharedProjects, 1);

  // Back below Free limits (1/2 members on proj1, 1/1 shared project) -> concurrent email acceptance race on the last slot!
  const raceEmailD = await createEmailInvitation(db, ownerA, proj1.id, { email: "dave@example.test", role: "viewer" }, { origin: ORIGIN, now });
  const raceEmailE = await createEmailInvitation(db, ownerA, proj1.id, { email: "erin@example.test", role: "viewer" }, { origin: ORIGIN, now });
  const emailRace = await Promise.allSettled([
    acceptInviteToken(db, userD, { token: raceEmailD.inviteUrl.split("/invite/")[1]! }, { email: "dave@example.test", emailVerified: true }, now),
    acceptInviteToken(db, userE, { token: raceEmailE.inviteUrl.split("/invite/")[1]! }, { email: "erin@example.test", emailVerified: true }, now),
  ]);
  assert.equal(emailRace.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(emailRace.filter((r) => r.status === "rejected" && (r.reason as { status?: number })?.status === 429).length, 1);
  assert.equal((await getProjectSharing(db, ownerA, proj1.id, now)).limits.projectMembers, 2);

  // Drop back to 1/2 members and run concurrent multi-use invite link acceptance race on the last slot!
  const winnerUserId = emailRace[0]!.status === "fulfilled" ? "u4" : "u5";
  await removeMember(db, ownerA, proj1.id, winnerUserId, now);
  const raceLink = await createInviteLink(db, ownerA, proj1.id, { role: "viewer", maxUses: 5 }, { origin: ORIGIN, now });
  const raceLinkToken = raceLink.url.split("/invite/")[1]!;
  const linkRace = await Promise.allSettled([
    acceptInviteToken(db, userD, { token: raceLinkToken }, { email: "dave@example.test", emailVerified: true }, now),
    acceptInviteToken(db, userE, { token: raceLinkToken }, { email: "erin@example.test", emailVerified: true }, now),
  ]);
  assert.equal(linkRace.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(linkRace.filter((r) => r.status === "rejected" && (r.reason as { status?: number })?.status === 429).length, 1);
  assert.equal((await getProjectSharing(db, ownerA, proj1.id, now)).limits.projectMembers, 2);
  const raceLinkRow = sqlite.prepare("SELECT use_count FROM project_invite_link WHERE id = ?").get(raceLink.id) as { use_count: number };
  assert.equal(raceLinkRow.use_count, 1);

  // Apex plan exposes unlimited shared projects (null) and 50 members/project.
  await updateBoardPlan(db, ownerA, { planId: "apex" }, now);
  const apexLimits = (await getProjectSharing(db, ownerA, proj2.id, now)).limits;
  assert.deepEqual(apexLimits, {
    planId: "apex",
    planName: "Apex",
    projectMembers: 0,
    projectMembersLimit: 50,
    sharedProjects: 1,
    sharedProjectsLimit: null,
    canInvite: true,
  });
});
