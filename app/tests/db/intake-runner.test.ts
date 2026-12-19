import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { spawnSync } from "node:child_process";
import { checkIntakeGateway } from "../../scripts/check-intake-gateway.ts";
import { migrateDomain } from "../../scripts/domain.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import { accept, consentStatus } from "../../src/server/legal.ts";
import { manage, activeAgent, resolveActor } from "../../src/server/tasks/identity.ts";
import { detail, listTasks, recordEvent, saveRequest, writeTask } from "../../src/server/tasks/service.ts";
import { saveProject } from "../../src/server/tasks/projects.ts";
import { createGeminiGatewayAdvisor } from "../../src/server/intake-runner/gemini-gateway.ts";
import { runIntakeOnce } from "../../src/server/intake-runner/runner.ts";
import type { PrivateRoutingSummary } from "../../src/server/intake-runner/routing.ts";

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
  async function completed(who = runner, title = "画面を修正", projectId?: string) {
    const task = await writeTask(db, who, { title, description: "private completed body", projectId: projectId ?? null });
    await recordEvent(db, who, task.id, "claim", {});
    await recordEvent(db, who, task.id, "complete", { version: 1, message: "private result https://secret.invalid/" });
  }
  async function request(title = "モバイル画面を直す", desc = "admin@example.invalid https://private.invalid/ Bearer SECRET") {
    return saveRequest(db, owner, { title, description: desc, intake: true, requestId: crypto.randomUUID() });
  }
  return { sqlite, db, owner, otherOwner, triage, runner, backup, foreign, allow, completed, request, register };
}

const recommend = { candidate: "c1", reason: "related_completions" };
const config = {
  accountId: "a".repeat(32), gatewayId: "mock-only", model: "gemini-example",
  gatewayToken: "synthetic-test-token", geminiApiKey: "synthetic-gemini-key",
};
const env = {
  CLOUDFLARE_ACCOUNT_ID: config.accountId, CF_AI_GATEWAY_ID: config.gatewayId,
  CF_AIG_TOKEN: config.gatewayToken, GEMINI_API_KEY: config.geminiApiKey,
};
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
    assert.equal(outbound.url, "https://gateway.ai.cloudflare.com/v1/" + config.accountId + "/mock-only/google-ai-studio/v1beta/models/gemini-example:generateContent");
    assert.equal(outbound.headers.get("cf-aig-authorization"), "Bearer synthetic-test-token");
    assert.equal(outbound.headers.get("cf-aig-collect-log"), "false");
    assert.equal(outbound.headers.get("cf-aig-collect-log-payload"), "false");
    assert.equal(outbound.headers.get("cf-aig-skip-cache"), "true");
    assert.equal(outbound.headers.get("cf-aig-max-attempts"), "1");
    assert.equal(outbound.redirect, "error");
    assert.equal(outbound.headers.get("x-goog-api-key"), config.geminiApiKey);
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

test("a quick request becomes visible to just the assigned poller without starting it", async (t) => {
  const f = await fixture(); t.after(() => f.sqlite.close());
  await f.allow();
  const request = await saveRequest(f.db, f.owner, { quickText: "モバイル画面を修正", requestId: crypto.randomUUID() });
  const project = await saveProject(f.db, f.owner, { name: "別件", color: "#265ab2" });
  for (let i = 0; i < 3; i++) await f.completed(f.backup, "UI", project.id);
  const invoke = () => runIntakeOnce(f.db, f.triage, { enabled: true, advisor: async () => recommend });
  assert.equal(await invoke(), "insufficient_evidence");
  await f.completed(); await f.completed();
  const poll = (who: typeof f.runner) => listTasks(f.db, who, new URLSearchParams("assigned_only=true"));
  assert.equal(await invoke(), "reserved");
  assert.deepEqual(await poll(f.triage), []);
  assert.deepEqual(await poll(f.backup), []);
  const [pending] = await poll(f.runner);
  assert.equal(pending.id, request.id);
  assert.equal(pending.projectId, null);
  assert.equal(pending.isAssignedToMe, true);
  assert.equal(pending.status, "pending");
  assert.equal(pending.version, 0);
  await assert.rejects(recordEvent(f.db, f.backup, request.id, "claim", { assignedOnly: true }), { status: 409 });
  const started = await recordEvent(f.db, f.runner, request.id, "claim", { assignedOnly: true });
  assert.equal(started.agentId, f.runner.agentId);
  assert.equal(started.status, "in_progress");
  assert.equal(started.events.length, 1);
  assert.deepEqual(await poll(f.runner), []);
});

test("intake does not overlook a tie outside the first 32 agent names", async (t) => {
  const f = await fixture(); t.after(() => f.sqlite.close());
  await f.allow();
  const request = await f.request();
  for (let i = 0; i < 30; i++) await f.register("agent-" + i);
  const last = await f.register("zz-last");
  for (const who of [f.runner, last]) {
    await f.completed(who); await f.completed(who);
  }
  let calls = 0;
  const outcome = await runIntakeOnce(f.db, f.triage, {
    enabled: true, advisor: async () => { calls++; return recommend; },
  });
  assert.equal(calls, 0);
  assert.equal(outcome, "insufficient_evidence");
  assert.equal((await detail(f.db, f.owner, request.id)).assignedAgentId, null);
});

test("intake rechecks the evidence when a competitor catches up during advice", async (t) => {
  const f = await fixture(); t.after(() => f.sqlite.close());
  await f.allow();
  const request = await f.request();
  await f.completed(); await f.completed(); await f.completed(f.backup);
  const outcome = await runIntakeOnce(f.db, f.triage, {
    enabled: true,
    advisor: async () => { await f.completed(f.backup); return recommend; },
  });
  assert.equal(outcome, "stale_or_unavailable");
  assert.equal((await detail(f.db, f.owner, request.id)).assignedAgentId, null);
});

test("a new policy during advice blocks reservation and subsequent calls", async (t) => {
  const f = await fixture(); t.after(() => f.sqlite.close());
  await f.allow();
  await f.completed(); await f.completed();
  const request = await f.request();
  let calls = 0;
  const advisor = async () => {
    calls++;
    f.sqlite.exec(`INSERT INTO legal_document
      SELECT 'privacy', max(version)+1, '2026-12-20', '変更', '新しい本文'
      FROM legal_document WHERE kind='privacy'`);
    return recommend;
  };
  for (let i = 0; i < 2; i++) {
    assert.equal(await runIntakeOnce(f.db, f.triage, { enabled: true, advisor }), "unavailable");
  }
  assert.equal(calls, 1);
  assert.equal((await detail(f.db, f.owner, request.id)).assignedAgentId, null);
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

test("manual check sends one fixed example and uses the two credentials only in their headers", async () => {
  for (const [decision, modelName] of [
    [recommend, ""],
    [{ candidate: "abstain", reason: "insufficient_evidence" }, "gemini-example"],
  ] as const) {
    const sent: Request[] = [];
    const result = await checkIntakeGateway({ ...env, GEMINI_MODEL: modelName, TASK: "private" }, async (request) => {
      sent.push(request);
      return model(decision);
    });
    assert.equal(result.ok, true);
    assert.equal(sent.length, 1);
    const [request] = sent;
    assert.equal(request.method, "POST");
    assert.equal(request.url, `https://gateway.ai.cloudflare.com/v1/${config.accountId}/mock-only/google-ai-studio/v1beta/models/${modelName || "gemini-flash-lite-latest"}:generateContent`);
    assert.equal(request.headers.get("cf-aig-authorization"), "Bearer " + env.CF_AIG_TOKEN);
    assert.equal(request.headers.get("x-goog-api-key"), env.GEMINI_API_KEY);
    request.headers.delete("cf-aig-authorization");
    request.headers.delete("x-goog-api-key");
    const body = await request.text();
    assert.doesNotMatch(JSON.stringify([...request.headers]) + body + result.message, /synthetic-test-token|synthetic-gemini-key|private/);
    assert.deepEqual(JSON.parse(JSON.parse(body).contents[0].parts[0].text), {
      topics: ["interface"], candidates: [{ alias: "c1", relatedCompletions: 2 }],
    });
  }
});

test("manual check rejects missing or invalid credentials before sending and redacts errors", async () => {
  let calls = 0;
  const fail = async () => { calls++; throw Error(env.GEMINI_API_KEY); };
  for (const key of Object.keys(env)) {
    assert.deepEqual(await checkIntakeGateway({ ...env, [key]: "" }, fail), { ok: false, message: "Missing configuration: " + key });
  }
  for (const override of [
    { GEMINI_API_KEY: env.CF_AIG_TOKEN }, { GEMINI_API_KEY: "invalid\n" + env.GEMINI_API_KEY },
    { CF_AIG_TOKEN: "x" }, { GEMINI_MODEL: "gemini-evil?key=" }, { CF_AI_GATEWAY_ID: "../" },
  ]) {
    assert.deepEqual(await checkIntakeGateway({ ...env, ...override }, fail), { ok: false, message: "Invalid gateway configuration." });
  }
  assert.equal(calls, 0);
  const run = spawnSync(process.execPath, ["scripts/check-intake-gateway.ts"], {
    env: { NODE_ENV: "test", GEMINI_API_KEY: env.GEMINI_API_KEY }, encoding: "utf8",
  });
  assert.equal(run.status, 1);
  assert.equal(run.stdout.trim(), "Missing configuration: CLOUDFLARE_ACCOUNT_ID, CF_AI_GATEWAY_ID, CF_AIG_TOKEN");
  assert.doesNotMatch(run.stderr, /synthetic-gemini-key/);
  assert.deepEqual(await checkIntakeGateway(env, fail), { ok: false, message: "Gateway connection failed or timed out." });
  assert.equal(calls, 1);
  for (const response of [
    new Response(env.CF_AIG_TOKEN, { status: 403 }), model({ ...recommend, candidate: "c2" }),
    model({ ...recommend, candidate: "abstain" }), model({ ...recommend, extra: env.GEMINI_API_KEY }),
  ]) {
    assert.deepEqual(await checkIntakeGateway(env, async () => response), {
      ok: false, message: `Invalid gateway response (HTTP ${response.status}).`,
    });
  }
});

test("Gemini adapter fails closed for malformed, blocked, oversized or non-success response", async () => {
  assert.throws(() => createGeminiGatewayAdvisor({ ...config, gatewayId: "../../evil" }, async () => model(recommend)), /Invalid intake/);
  const summary = { topics: ["interface"], candidates: [{ alias: "c1", relatedCompletions: 2 }] } as const;
  // Valid JSON at both sides of the limit distinguishes a size check from a parser failure.
  const valid = await model(recommend).text();
  const exact = createGeminiGatewayAdvisor(config, async () => new Response(valid.padEnd(16_384)));
  assert.deepEqual(await exact(summary), recommend);
  for (const response of [
    model(recommend, "SAFETY"),
    new Response(valid, { status: 429 }),
    new Response(valid.padEnd(16_385)),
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
