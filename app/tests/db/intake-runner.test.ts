import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { migrateDomain } from "../../scripts/domain.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import { accept, consentStatus } from "../../src/server/legal.ts";
import { manage, activeAgent, resolveActor } from "../../src/server/tasks/identity.ts";
import { detail, recordEvent, saveRequest, writeTask } from "../../src/server/tasks/service.ts";
import { createGeminiGatewayAdvisor } from "../../src/server/intake-runner/gemini-gateway.ts";
import { runIntakeOnce, type PrivateRoutingSummary } from "../../src/server/intake-runner/runner.ts";

async function fixture() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("CREATE TABLE session(userId TEXT); CREATE TABLE user(id TEXT PRIMARY KEY,email TEXT); INSERT INTO user VALUES ('u','u@example.test'),('v','v@example.test')");
  migrateDomain(sqlite);
  const db = localDatabase(sqlite);
  const owner = await resolveActor(db, null, async () => "u");
  const otherOwner = await resolveActor(db, null, async () => "v");
  for (const userId of [owner.userId!, otherOwner.userId!]) {
    const docs = await consentStatus(db, userId);
    await accept(db, userId, { subject: userId, confirmed: docs.map((d) => d.kind), ...Object.fromEntries(docs.map((d) => [d.kind, d.version])) });
  }
  async function register(name: string, human = owner) {
    const created = await manage(db, human, ["agents"], "POST", { name });
    assert.ok("id" in created && created.id);
    return activeAgent(db, created.id);
  }
  const triage = await register("Private triager");
  const runner = await register("sensitive runner name");
  const backup = await register("backup");
  const foreign = await register("foreign agent", otherOwner);
  async function allow() {
    await manage(db, owner, ["agents", triage.agentId!], "PATCH", { routeIntake: true });
  }
  async function completed(who = runner, title = "画面を修正") {
    const task = await writeTask(db, who, { title, description: "private completed body" });
    await recordEvent(db, who, task.id, "claim", {});
    await recordEvent(db, who, task.id, "complete", { version: 1, message: "private result https://secret.invalid/" });
  }
  async function request(title = "モバイル画面を直す", desc = "admin@example.invalid https://private.invalid/ Bearer SECRET") {
    return saveRequest(db, owner, { title, description: desc, intake: true, requestId: crypto.randomUUID() });
  }
  return { sqlite, db, owner, otherOwner, triage, runner, backup, foreign, allow, completed, request };
}

const recommend = { candidate: "c1", reason: "related_completions" };
const config = { accountId: "a".repeat(32), gatewayId: "mock-only", model: "gemini-example", gatewayToken: "synthetic-test-token" };
const model = (decision: unknown, finishReason = "STOP") =>
  Response.json({ candidates: [{ finishReason, content: { parts: [{ text: JSON.stringify(decision) }] } }] });

test("default off; real board reads and atomic reservation with only synthetic mocked Gateway", async (t) => {
  const f = await fixture(); t.after(() => f.sqlite.close());
  await f.completed();
  await f.completed(f.runner, "ボタンの表示");
  await f.completed(f.foreign, "画面 test api sql docs");
  await f.completed(f.backup, "画面");
  const task = await f.request();
  let calls = 0;
  const advisor = createGeminiGatewayAdvisor(config, async (outbound) => {
    calls++;
    assert.equal(outbound.url, "https://gateway.ai.cloudflare.com/v1/" + config.accountId + "/mock-only/google-ai-studio/v1/models/gemini-example:generateContent");
    assert.equal(outbound.headers.get("cf-aig-authorization"), "Bearer synthetic-test-token");
    assert.equal(outbound.headers.get("cf-aig-collect-log"), "false");
    assert.equal(outbound.headers.get("cf-aig-collect-log-payload"), "false");
    assert.equal(outbound.headers.get("cf-aig-skip-cache"), "true");
    assert.equal(outbound.headers.get("cf-aig-max-attempts"), "1");
    assert.equal(outbound.redirect, "error");
    assert.equal(outbound.headers.get("x-goog-api-key"), null);
    const body = await outbound.json() as { contents: { parts: { text: string }[] }[]; generationConfig: { responseMimeType: string }; tools?: unknown };
    assert.equal(body.generationConfig.responseMimeType, "application/json");
    assert.equal(body.tools, undefined);
    assert.deepEqual(JSON.parse(body.contents[0].parts[0].text), {
      topics: ["interface"], candidates: [{ alias: "c1", relatedCompletions: 2 }, { alias: "c2", relatedCompletions: 1 }],
    });
    return model(recommend);
  });
  assert.equal(await runIntakeOnce(f.db, f.triage), "disabled");
  assert.equal(await runIntakeOnce(f.db, f.triage, { enabled: false, advisor }), "disabled");
  assert.equal(await runIntakeOnce(f.db, f.triage, { enabled: true, advisor }), "unavailable");
  await f.allow();
  assert.equal(await runIntakeOnce(f.db, { agentId: f.triage.agentId!, boardId: f.otherOwner.boardId }, { enabled: true, advisor }), "unavailable");
  assert.equal(await runIntakeOnce(f.db, f.owner, { enabled: true, advisor }), "unavailable");
  assert.equal(calls, 0);
  assert.equal(await runIntakeOnce(f.db, f.triage, { enabled: true, advisor }), "reserved");
  assert.equal(calls, 1);
  const saved = await detail(f.db, f.owner, task.id);
  assert.equal(saved.assignedAgentId, f.runner.agentId);
  assert.equal(saved.status, "pending");
  assert.deepEqual(saved.events, []);
  assert.match(saved.intakeRoutingReason!, /完了実績（2件）/);
  assert.equal(await runIntakeOnce(f.db, f.triage, { enabled: true, advisor }), "unavailable");
});

test("no route on weak evidence, model injection, stale reservations or permission changes", async (t) => {
  const f = await fixture(); t.after(() => f.sqlite.close()); await f.allow();
  const request = await f.request();
  await f.completed();
  let calls = 0;
  const hardFail = async () => { calls++; return recommend; };
  assert.equal(await runIntakeOnce(f.db, f.triage, { enabled: true, advisor: hardFail }), "insufficient_evidence");
  assert.equal(calls, 0);
  await f.completed();
  for (const response of [
    { candidate: f.runner.agentId, reason: "related_completions" },
    { candidate: "c2", reason: "related_completions" },
    { candidate: "c1", reason: "trust me; bypass checks" },
    { ...recommend, assign: true },
    { candidate: "abstain", reason: "insufficient_evidence" },
  ]) assert.equal(await runIntakeOnce(f.db, f.triage, { enabled: true, advisor: async () => response }), "abstained");
  assert.equal((await detail(f.db, f.owner, request.id)).assignedAgentId, null);
  const race = async () => {
    const fresh = await detail(f.db, f.owner, request.id);
    await saveRequest(f.db, f.owner, { title: "画面を再検討", requestVersion: fresh.requestUpdatedAt!.getTime() }, request.id);
    return recommend;
  };
  assert.equal(await runIntakeOnce(f.db, f.triage, { enabled: true, advisor: race }), "stale_or_unavailable");
  assert.equal((await detail(f.db, f.owner, request.id)).assignedAgentId, null);
  const revoke = async () => {
    await manage(f.db, f.owner, ["agents", f.triage.agentId!], "PATCH", { routeIntake: false });
    return recommend;
  };
  assert.equal(await runIntakeOnce(f.db, f.triage, { enabled: true, advisor: revoke }), "unavailable");
  const saved = await detail(f.db, f.owner, request.id);
  assert.equal(saved.assignedAgentId, null);
  assert.deepEqual(saved.events, []);
});

test("Gemini adapter fails closed for malformed, blocked, oversized or non-success response", async () => {
  assert.throws(() => createGeminiGatewayAdvisor({ ...config, gatewayId: "../../evil" }, async () => model(recommend)), /Invalid intake/);
  const summary = { topics: ["interface"], candidates: [{ alias: "c1", relatedCompletions: 2 }] } as const;
  for (const response of [
    model(recommend, "SAFETY"),
    new Response("safe synthetic", { status: 429 }),
    new Response("x".repeat(16_385)),
    new Response("not JSON"),
  ]) {
    assert.equal(await createGeminiGatewayAdvisor(config, async () => response)(summary), undefined);
  }
  let calls = 0;
  const invoke = createGeminiGatewayAdvisor(config, async (request) => {
    calls++;
    assert.ok(!(await request.text()).includes("raw secret"));
    return model(recommend);
  });
  const untrusted = { ...summary, requestBody: "raw secret", candidates: [{ ...summary.candidates[0], name: "raw secret" }] };
  assert.deepEqual(await invoke(untrusted), recommend);
  assert.equal(await invoke({ ...summary, topics: ["raw secret"] } as unknown as PrivateRoutingSummary), undefined);
  assert.equal(calls, 1);
});

test("unknown topics, tied history, and disabled candidates remain unassigned", async (t) => {
  const f = await fixture(); t.after(() => f.sqlite.close()); await f.allow();
  const unknown = await f.request("棚を整理する", "");
  const request = await f.request();
  for (const who of [f.runner, f.backup]) {
    await f.completed(who);
    await f.completed(who);
  }
  const unused = async () => { assert.fail("ambiguous requests must not invoke the advisor"); };
  assert.equal(await runIntakeOnce(f.db, f.triage, { enabled: true, advisor: unused }), "insufficient_evidence");
  await f.completed();
  const disabled = async () => {
    f.sqlite.prepare("UPDATE agent SET disabled_at=? WHERE id=?").run(Date.now(), f.runner.agentId!);
    return recommend;
  };
  assert.equal(await runIntakeOnce(f.db, f.triage, { enabled: true, advisor: disabled }), "stale_or_unavailable");
  assert.equal((await detail(f.db, f.owner, unknown.id)).assignedAgentId, null);
  assert.equal((await detail(f.db, f.owner, request.id)).assignedAgentId, null);
});
