import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { migrateDomain } from "../../scripts/domain.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import { checkAlerts, recordHttp } from "../../src/server/alerts.ts";
import { getBoardPlanAndBilling } from "../../src/server/billing/service.ts";
import { probePath, probeProof } from "../../src/server/intake-runner/probe.ts";
import { liveProbePath, liveProbeProof } from "../../src/server/live/probe.ts";
import { LIVE_SCREENS, LIVE_SESSION_MAX_DURATION_SEC } from "../../src/server/live/session.ts";
import { channelPreferences } from "../../src/server/notifications/preferences.ts";
import { resolveHayateInput } from "../../src/server/tasks/hayate-contexts.ts";
import { manage, resolveActor } from "../../src/server/tasks/identity.ts";
import { updateInstructions } from "../../src/server/tasks/instructions.ts";
import { saveProject } from "../../src/server/tasks/projects.ts";
import { boardSnapshot, recordEvent, saveRequest, snoozeQuestion } from "../../src/server/tasks/service.ts";
import { formatBillingCurrencyAmount, formatBillingDate } from "../../src/shared/billing.ts";
import { planList } from "../../src/shared/plans.ts";
import {
  compareSemverTags as scriptCompareSemverTags,
  parseSemverTag as scriptParseSemverTag,
  semverTagPattern as scriptSemverTagPattern,
} from "../../scripts/deployment-release.mjs";
import { compareSemverTags, parseSemverTag, semverTagPattern } from "../../src/shared/semver.ts";
import { legacyBoardHashPattern } from "../../src/shared/routes.ts";

function createMigratedNodeDb() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`
    CREATE TABLE session(userId TEXT);
    CREATE TABLE user(id TEXT PRIMARY KEY, name TEXT, email TEXT, emailVerified INTEGER DEFAULT 1, createdAt INTEGER DEFAULT 0, updatedAt INTEGER DEFAULT 0);
  `);
  migrateDomain(sqlite);
  return { sqlite, db: localDatabase(sqlite) };
}

test("snoozeQuestion は task_state を単一主キー検索に統合し、自ボードと共有プロジェクトの両方で正しく動作する", async () => {
  const { sqlite, db } = createMigratedNodeDb();
  const plan = sqlite
    .prepare(
      `EXPLAIN QUERY PLAN
       SELECT task_id, board_id FROM task_state
       WHERE latest_kind = 'question' AND latest_event_id = ? AND status = 'waiting_for_input'
       LIMIT 1`,
    )
    .all("q1") as Array<{ detail: string }>;
  assert.ok(
    plan.some((row) => row.detail.includes("sqlite_autoindex_task_event_1")),
    `Expected primary-key lookup on task_event, got: ${plan.map((r) => r.detail).join(" | ")}`,
  );

  // Source check: snoozeQuestion queries taskState only once (combining own + shared lookup).
  const serviceSrc = readFileSync("src/server/tasks/service.ts", "utf8");
  const snoozeFn = serviceSrc.slice(
    serviceSrc.indexOf("export async function snoozeQuestion("),
    serviceSrc.indexOf("export async function boardSnapshot("),
  );
  assert.equal(
    (snoozeFn.match(/\.from\(taskState\)/g) ?? []).length,
    1,
    "snoozeQuestion should query taskState only once",
  );

  // Runtime behavior verification for own board + shared project editor + viewer forbidden.
  sqlite.exec(`
    INSERT INTO user(id,name,email,createdAt,updatedAt) VALUES
      ('u1','Owner','o@example.test',0,0),
      ('u2','Editor','e@example.test',0,0),
      ('u3','Viewer','v@example.test',0,0);
  `);
  const owner = await resolveActor(db, null, async () => "u1");
  const editor = await resolveActor(db, null, async () => "u2");
  const viewer = await resolveActor(db, null, async () => "u3");
  const proj = await saveProject(db, owner, { name: "Shared", color: "#2255aa" });
  sqlite
    .prepare("INSERT INTO project_member(project_id,board_id,user_id,role,joined_at,updated_at) VALUES (?,?,?,?,0,0)")
    .run(proj.id, owner.boardId, "u2", "editor");
  sqlite
    .prepare("INSERT INTO project_member(project_id,board_id,user_id,role,joined_at,updated_at) VALUES (?,?,?,?,0,0)")
    .run(proj.id, owner.boardId, "u3", "viewer");
  const createdAgent = await manage(db, owner, ["agents"], "POST", { name: "AI" });
  assert.ok("id" in createdAgent);
  const agentActor = { boardId: owner.boardId, agentId: createdAgent.id };
  const created = await saveRequest(db, owner, {
    title: "確認タスク",
    description: "",
    projectId: proj.id,
    assignedAgentId: createdAgent.id,
    requestId: crypto.randomUUID(),
  });
  const claimed = await recordEvent(db, agentActor, created.id, "claim", { version: 0, assignedOnly: false });
  const asked = await recordEvent(db, agentActor, created.id, "questions", {
    version: claimed.version,
    message: "確認お願いします",
  });
  assert.ok(typeof asked.latestEventId === "string");
  const questionId = asked.latestEventId;

  const future = Date.now() + 3_600_000;
  await snoozeQuestion(db, owner, { questionId, until: future });
  const snap = await boardSnapshot(db, owner, new Date(future - 10_000));
  assert.equal(snap.snoozed.length, 1);
  assert.equal(snap.snoozed[0]!.questionId, questionId);
  const snapAfter = await boardSnapshot(db, owner, new Date(future + 10_000));
  assert.equal(snapAfter.snoozed.length, 0);

  // Shared editor can snooze per-member; viewer is rejected with 403.
  await snoozeQuestion(db, editor, { questionId, until: future });
  const editorSnap = await boardSnapshot(db, editor, new Date(future - 10_000));
  assert.equal(editorSnap.snoozed.length, 1);
  assert.equal(editorSnap.snoozed[0]!.questionId, questionId);
  await assert.rejects(
    snoozeQuestion(db, viewer, { questionId, until: future }),
    (err: unknown) => err instanceof Error && "status" in err && (err as { status: number }).status === 403,
  );
  sqlite.close();
});

test("D1 バッチ化: billing・preferences・legal・admin・oauth・alerts・hayate-contexts が単一 batch で実行される", async () => {
  const { sqlite, db } = createMigratedNodeDb();
  sqlite.exec(`
    INSERT INTO user(id,name,email,createdAt,updatedAt) VALUES
      ('u1','Owner','o@example.test',0,0),
      ('u2','Member','m@example.test',0,0);
  `);
  const owner = await resolveActor(db, null, async () => "u1");
  const member = await resolveActor(db, null, async () => "u2");
  const proj = await saveProject(db, owner, { name: "SharedProj", color: "#2255aa" });
  sqlite
    .prepare("INSERT INTO project_member(project_id,board_id,user_id,role,joined_at,updated_at) VALUES (?,?,?,?,0,0)")
    .run(proj.id, owner.boardId, "u2", "editor");
  const v1 = await updateInstructions(db, owner, {
    version: 0,
    hook: "on_claim",
    instructions: "SECRET BOARD RULE",
  });
  const v2 = await updateInstructions(db, owner, {
    version: v1.version,
    project_id: proj.id,
    hook: "on_claim",
    instructions: "SHARED PROJECT RULE",
  });
  await updateInstructions(db, owner, {
    version: v2.version,
    project_id: proj.id,
    hook: "before_review",
    instructions: "REVIEW PROJECT RULE",
  });

  // Count db.batch and db.select calls when running batched services.
  let batchCalls = 0;
  let selectCalls = 0;
  const origBatch = db.batch.bind(db);
  const origSelect = db.select.bind(db);
  const trackedDb = new Proxy(db, {
    get(target, prop, receiver) {
      if (prop === "batch") {
        return (...args: Parameters<typeof db.batch>) => {
          batchCalls++;
          return origBatch(...args);
        };
      }
      if (prop === "select") {
        return (...args: Parameters<typeof db.select>) => {
          selectCalls++;
          return origSelect(...args);
        };
      }
      return Reflect.get(target, prop, receiver);
    },
  });

  const planBilling = await getBoardPlanAndBilling(trackedDb, owner.boardId, {});
  assert.equal(planBilling.plan.id, "free");
  assert.equal(batchCalls, 1, "getBoardPlanAndBilling must batch overview + billing in 1 db.batch call");

  batchCalls = 0;
  const prefs = await channelPreferences(trackedDb, owner);
  assert.equal(prefs.emailEnabled, true);
  assert.equal(batchCalls, 1, "channelPreferences must batch email + channel rows in 1 db.batch call");

  // Shared-project instruction + instruction_overview contexts resolve via postBatch and never leak owner's board rules.
  batchCalls = 0;
  selectCalls = 0;
  const sharedContexts = await resolveHayateInput(
    trackedDb,
    member,
    [
      { kind: "instruction", hook: "on_claim", projectId: proj.id },
      { kind: "instruction_overview", projectId: proj.id },
    ],
  );
  assert.equal(sharedContexts.attachedContexts.length, 2);
  const instrCtx = sharedContexts.attachedContexts[0]!;
  assert.equal(instrCtx.kind, "instruction");
  assert.equal(instrCtx.instructions, "SHARED PROJECT RULE");
  assert.equal("boardInstructions" in instrCtx ? instrCtx.boardInstructions : undefined, undefined);
  const overviewCtx = sharedContexts.attachedContexts[1]!;
  assert.equal(overviewCtx.kind, "instruction_overview");
  assert.ok(overviewCtx.hooks.every((h) => h.boardConfigured === false));
  assert.equal(overviewCtx.hooks.find((h) => h.hook === "on_claim")?.instructions, "SHARED PROJECT RULE");
  assert.equal(overviewCtx.hooks.find((h) => h.hook === "before_review")?.instructions, "REVIEW PROJECT RULE");
  assert.ok(!JSON.stringify(sharedContexts.attachedContexts).includes("SECRET BOARD RULE"));
  assert.equal(batchCalls, 2, "initial batch + single postBatch should resolve all shared instruction contexts");
  assert.equal(selectCalls, 23, `unexpected redundant select calls (${selectCalls})`);

  // alerts.ts batches transition writes instead of awaiting each in a loop.
  const now = 1_700_000_000_000;
  for (let i = 0; i < 3; i++) await recordHttp(db, "tasks", 500, "UNCLASSIFIED", now - 1000);
  const alertRes = await checkAlerts(db, now, true);
  assert.ok(alertRes.incidents.some((inc) => inc.operation === "tasks"));
  const alertsSrc = readFileSync("src/server/alerts.ts", "utf8");
  assert.doesNotMatch(alertsSrc, /for\s*\(\s*const status of statuses\s*\)\s*\n?\s*await transition\(/);

  // Source guards for batched routes and services (all 5 billing actions use boardOwnerCheckQuery in db.batch).
  const billingSrc = readFileSync("src/server/billing/service.ts", "utf8");
  assert.match(billingSrc, /function boardOwnerCheckQuery\(/);
  assert.equal(
    (billingSrc.match(/boardOwnerCheckQuery\(db, \{ \.\.\.actor, userId: actor\.userId \}\)/g) ?? []).length,
    6,
    "boardOwnerCheckQuery should be used by verifyBoardOwner plus all 5 batched billing actions",
  );

  const legalPageSrc = readFileSync("src/app/legal-document.tsx", "utf8");
  assert.match(legalPageSrc, /db\.batch\(\[\s*documentQuery\(/);
  assert.doesNotMatch(legalPageSrc, /Promise\.all\(\[\s*document\(/);

  const adminPageSrc = readFileSync("src/app/%5Fadmin/[[...section]]/route.ts", "utf8");
  assert.match(adminPageSrc, /db\.batch\(\[\s*acceptedQuery\(/);

  const hayateCtxSrc = readFileSync("src/server/tasks/hayate-contexts.ts", "utf8");
  assert.doesNotMatch(hayateCtxSrc, /await getInstructions\(db,\s*actor/);
  assert.doesNotMatch(hayateCtxSrc, /await sharedInstructionSummary\(db,/);
  assert.doesNotMatch(hayateCtxSrc, /await sharedInstructionReadQuery\(/);

  sqlite.close();
});

test("SSOT・ホットパス最適化: billing フォーマッタ・pngDimensions・LIVE_SCREENS/MAX_DURATION・adminSections・site.js・probe・later/admin DOM", async () => {
  // 1. Cached Intl formatters in shared/billing.ts preserve exact output.
  const billingSharedSrc = readFileSync("src/shared/billing.ts", "utf8");
  assert.match(billingSharedSrc, /const currencyFormatters = new Map/);
  assert.match(billingSharedSrc, /const billingDateFormatter = new Intl\.DateTimeFormat/);
  assert.equal(formatBillingCurrencyAmount(600, "jpy"), "￥600");
  assert.equal(formatBillingDate("2026-04-15T00:00:00Z"), "2026年4月15日");

  // 2. projects.ts reuses pngDimensions from attachments/content.ts and rejects malformed PNG header.
  const projectsSrc = readFileSync("src/server/tasks/projects.ts", "utf8");
  assert.match(projectsSrc, /import\s*\{[^}]*pngDimensions[^}]*\}\s*from\s*"\.\.\/attachments\/content\.ts";/);
  assert.doesNotMatch(projectsSrc, /bytes\.readUInt32BE\(16\)/);
  const { sqlite, db } = createMigratedNodeDb();
  sqlite.exec(`
    INSERT INTO user(id,name,email,createdAt,updatedAt) VALUES ('u1','Owner','o@example.test',0,0);
    INSERT INTO board(id,owner_id,created_at) VALUES ('b1','u1',0);
  `);
  const fakePng = "data:image/png;base64," + Buffer.alloc(32, 0).toString("base64");
  await assert.rejects(
    saveProject(db, { boardId: "b1", userId: "u1" }, { name: "IconTest", color: "#2255aa", defaults: { icon: fakePng } }),
    (err: unknown) => err instanceof Error && "status" in err && (err as { status: number }).status === 400,
  );
  sqlite.close();

  // 3. LIVE_SESSION_MAX_DURATION_SEC derives from planList and LIVE_SCREENS is shared with ask.ts.
  const expectedMax = Math.max(...planList.map((p) => p.limits.liveSessionMaxSeconds ?? 0));
  assert.equal(LIVE_SESSION_MAX_DURATION_SEC, expectedMax);
  const liveSessionSrc = readFileSync("src/server/live/session.ts", "utf8");
  assert.match(liveSessionSrc, /planList/);
  const askSrc = readFileSync("src/server/tasks/ask.ts", "utf8");
  assert.doesNotMatch(askSrc, /const screens = \["Todo"/);
  assert.equal(LIVE_SCREENS.length, 8);

  // 4. adminSections SSOT & site.js legacyBoardHashPattern parity.
  const routesSrc = readFileSync("src/shared/routes.ts", "utf8");
  assert.match(routesSrc, /export const adminSections = \[/);
  const adminPageSrc = readFileSync("src/app/%5Fadmin/[[...section]]/route.ts", "utf8");
  assert.match(adminPageSrc, /adminSections/);
  const siteJs = readFileSync("../docs/site/site.js", "utf8");
  assert.ok(
    siteJs.includes(`/${legacyBoardHashPattern.source}/.test(`),
    "docs/site/site.js legacy hash regex must stay identical to shared/routes.ts legacyBoardHashPattern",
  );

  // 5. Shared internal-probe.ts helper preserves exact HMAC signatures.
  const intakeProbeSrc = readFileSync("src/server/intake-runner/probe.ts", "utf8");
  const liveProbeSrc = readFileSync("src/server/live/probe.ts", "utf8");
  assert.match(intakeProbeSrc, /from "\.\.\/internal-probe\.ts"/);
  assert.match(liveProbeSrc, /from "\.\.\/internal-probe\.ts"/);
  assert.equal(probeProof("k".repeat(32), "dev", "https://taka.example", 12345).length, 64);
  assert.equal(liveProbeProof("k".repeat(32), "dev", "https://taka.example", 12345).length, 64);
  assert.notEqual(
    probeProof("k".repeat(32), "dev", "https://taka.example", 12345),
    liveProbeProof("k".repeat(32), "dev", "https://taka.example", 12345),
  );
  assert.notEqual(probePath, liveProbePath);

  // 6. Hot-path DOM layout caching in later.js and docs/admin/admin.js.
  const laterSrc = readFileSync("public/live/later.js", "utf8");
  assert.match(laterSrc, /const rects = opened\.options\.map\(\(entry\) => entry\.option\.getBoundingClientRect\(\)\);/);
  const adminJs = readFileSync("../docs/admin/admin.js", "utf8");
  assert.match(adminJs, /requestAnimationFrame\(\(\) => \{/);
  assert.doesNotMatch(adminJs, /window\.addEventListener\("resize",\s*drawChart\);/);
  assert.doesNotMatch(adminJs, /el\.onpointermove = \(e\) => \{[\s\S]{0,160}el\.getBoundingClientRect\(\)/);

  // 7. src/shared/semver.ts parity with standalone scripts/deployment-release.mjs.
  assert.equal(semverTagPattern.source, scriptSemverTagPattern.source);
  for (const sample of ["v0.1.0", "v12.34.56", "v01.0.0", "1.2.3", "v1.2.3-rc1", ""]) {
    assert.equal(parseSemverTag(sample), scriptParseSemverTag(sample), `parseSemverTag mismatch for ${sample}`);
  }
  assert.equal(compareSemverTags("v1.2.0", "v1.10.0"), scriptCompareSemverTags("v1.2.0", "v1.10.0"));
  assert.equal(compareSemverTags("v2.0.0", "v1.9.9"), scriptCompareSemverTags("v2.0.0", "v1.9.9"));
});

test("デッドコード撤去: 未使用関数・型エイリアス・スタブ HTML が残存しない", () => {
  const accessSrc = readFileSync("src/server/tasks/access.ts", "utf8");
  assert.doesNotMatch(accessSrc, /export async function listUserSharedProjects\(/);
  assert.doesNotMatch(accessSrc, /export async function listAgentSharedProjects\(/);

  const planPanelSrc = readFileSync("src/app/account/plan-panel.tsx", "utf8");
  assert.doesNotMatch(planPanelSrc, /export type PlanBillingMode\b/);
  assert.doesNotMatch(planPanelSrc, /export type PlanBillingStatus\b/);

  assert.equal(existsSync("../docs/mockups/mobile.html"), false);
});
