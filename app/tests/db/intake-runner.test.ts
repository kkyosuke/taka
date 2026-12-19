import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { probeGateway } from "../../src/server/intake-runner/probe.ts";
import { listIntake } from "../../src/server/tasks/intake.ts";
import { checkIntakeGateway } from "../../scripts/check-intake-gateway.ts";
import { migrateDomain } from "../../scripts/domain.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import { accept, consentStatus } from "../../src/server/legal.ts";
import { manage, activeAgent, resolveActor } from "../../src/server/tasks/identity.ts";
import { assignTask, detail, listTasks, recordEvent, saveRequest, writeTask } from "../../src/server/tasks/service.ts";
import { saveProject } from "../../src/server/tasks/projects.ts";
import { createGeminiGatewayAdvisor, workerAdvisor, type GatewayRun } from "../../src/server/intake-runner/gemini-gateway.ts";
import { runHayate, runIntakeOnce } from "../../src/server/intake-runner/runner.ts";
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
const config = { model: "gemini-example", geminiApiKey: "synthetic-gemini-key" };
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
  const advisor = createGeminiGatewayAdvisor(config, async (outbound, options) => {
    calls++;
    assert.equal(outbound.provider, "google-ai-studio");
    assert.equal(outbound.endpoint, "v1beta/models/gemini-example:generateContent");
    assert.deepEqual(outbound.headers, { "x-goog-api-key": config.geminiApiKey, "content-type": "application/json" });
    assert.deepEqual(options.gateway, { collectLog: false, skipCache: true, retries: { maxAttempts: 1 }, requestTimeoutMs: 8000 });
    assert.deepEqual(options.extraHeaders, { "cf-aig-collect-log-payload": "false" });
    assert.ok(options.signal instanceof AbortSignal);
    const body = outbound.query as { contents: { parts: { text: string }[] }[]; generationConfig: { responseMimeType: string }; tools?: unknown };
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

test("Gemini adapter fails closed for malformed, blocked, oversized or non-success response", async () => {
  assert.throws(() => createGeminiGatewayAdvisor({ ...config, model: "../../evil" }, async () => model(recommend)), /Invalid intake/);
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
    assert.ok(!JSON.stringify(request.query).includes("raw secret"));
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

test("dev and prd checks isolate the environment signature, binding and fixed request", async () => {
  const calls: Parameters<GatewayRun>[0][] = [];
  const connections: string[] = [];
  const run: GatewayRun = async (request) => {
    calls.push(request);
    return model(recommend);
  };
  const caller = { TAKA_STAGE: "dev", TAKA_CRON_SECRET: "s".repeat(32), CLOUDFLARE_CUSTOM_DOMAIN: "taka.example.org" };
  const env = {
    TAKA_CRON_SECRET: caller.TAKA_CRON_SECRET, BETTER_AUTH_URL: "https://taka.example.org",
    TAKA_STAGE: "dev", INTAKE_GATEWAY: "taka-intake-dev", GEMINI_API_KEY: config.geminiApiKey,
    AI: { gateway(id: string) { connections.push(id); return { run }; } },
  };
  let sent!: Request;
  assert.equal(await checkIntakeGateway(caller, async (request) => {
    sent = request;
    return probeGateway(request, env);
  }), undefined);
  assert.equal(sent.redirect, "error");
  assert.equal(sent.body, null);
  assert.doesNotMatch(JSON.stringify([...sent.headers]), /s{32}|synthetic-gemini-key/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].headers["x-goog-api-key"], config.geminiApiKey);
  assert.equal(calls[0].endpoint, "v1beta/models/gemini-flash-lite-latest:generateContent");
  assert.doesNotMatch(JSON.stringify(calls[0].query), /s{32}|synthetic-gemini-key/);
  const prd = { ...env, TAKA_STAGE: "prd", INTAKE_GATEWAY: "taka-intake-prd" };
  assert.equal((await probeGateway(sent, prd)).status, 401);
  assert.equal((await probeGateway(sent, { ...env, TAKA_STAGE: "test" })).status, 404);
  assert.equal((await probeGateway(sent, { ...env, GEMINI_API_KEY: undefined })).status, 503);
  assert.equal((await probeGateway(sent, { ...env, TAKA_CRON_SECRET: "t".repeat(32) })).status, 401);
  assert.equal((await probeGateway(sent, { ...env, INTAKE_GATEWAY: "wrong" })).status, 502);
  assert.equal((await probeGateway(new Request(sent.url, { method: "POST" }), env)).status, 401);
  assert.equal(calls.length, 1);
  assert.equal(workerAdvisor({ ...env, TAKA_STAGE: "test" }), undefined);
  assert.equal(workerAdvisor({ ...prd, GEMINI_API_KEY: undefined }), undefined);
  assert.equal(await checkIntakeGateway({ ...caller, TAKA_STAGE: "prd" }, async (request) => {
    assert.equal((await probeGateway(request, env)).status, 401);
    assert.equal((await probeGateway(request, { ...prd, INTAKE_GATEWAY: env.INTAKE_GATEWAY })).status, 502);
    assert.equal((await probeGateway(request, { ...prd, AI: undefined })).status, 502);
    return probeGateway(request, prd);
  }), undefined);
  assert.equal(calls.length, 2);
  assert.deepEqual(connections, ["taka-intake-dev", "taka-intake-prd"]);
  assert.deepEqual(calls[0].query, calls[1].query);
  assert.match((await checkIntakeGateway({ ...caller, TAKA_STAGE: "unknown" }, async () => assert.fail()))!, /configuration/);
  assert.match((await checkIntakeGateway({}, async () => assert.fail()))!, /configuration/);
  assert.equal(await checkIntakeGateway(caller, async () => new Response(config.geminiApiKey, { status: 502 })),
    "Gateway check failed (HTTP 502).");
});

test("Gemini consent applies only to a newly inserted quick request on this board", async (t) => {
  const f = await fixture(); t.after(() => f.sqlite.close());
  const approvals: boolean[] = [];
  const create = (data: Record<string, unknown>) => saveRequest(f.db, f.owner, data, undefined,
    (_, useGemini) => approvals.push(useGemini));
  const data = { requestId: crypto.randomUUID(), quickText: "画面修正" };
  const geminiBoardId = f.owner.boardId;
  for (const invalid of [f.otherOwner.boardId, true, "", null])
    await assert.rejects(create({ ...data, geminiBoardId: invalid }), { status: 400 });
  await assert.rejects(create({ title: "詳細", requestId: data.requestId, geminiBoardId }), { status: 400 });
  await create(data);
  await create({ ...data, geminiBoardId });
  await create({ ...data, requestId: crypto.randomUUID(), geminiBoardId });
  await create({ ...data, requestId: crypto.randomUUID() });
  assert.deepEqual(approvals, [false, true, false]);
});

test("explicit auto-assignment off keeps a quick request out of routing and an old retry cannot turn it on", async (t) => {
  const f = await fixture(); t.after(() => f.sqlite.close()); await f.allow();
  await f.completed(); await f.completed();
  const data = { requestId: crypto.randomUUID(), quickText: "画面修正", autoAssign: false };
  const starts: string[] = [];
  const create = (input: Record<string, unknown>) => saveRequest(f.db, f.owner, input, undefined,
    (id) => starts.push(id));
  const saved = await create(data);
  assert.equal(saved.hayate, null);
  assert.equal(saved.intake, false);
  assert.equal(saved.assignedAgentId, null);
  assert.equal(saved.quickRequest, true);
  assert.equal((await create(data)).id, saved.id);
  assert.deepEqual((await listIntake(f.db, f.triage)).requests, []);
  assert.deepEqual(starts, []);
  await assert.rejects(create({ ...data, autoAssign: "false" }), { status: 400 });
  await assert.rejects(create({ ...data, geminiBoardId: f.owner.boardId }), { status: 400 });
  await assert.rejects(create({ ...data, autoAssign: true }), { status: 409 });
  assert.deepEqual(starts, []);
  const on = await create({ ...data, requestId: crypto.randomUUID(), autoAssign: true });
  assert.equal(on.hayate, "classifying");
  assert.deepEqual(starts, [on.id]);
});

test("only a new quick request starts Hayate, then only the selected AI can claim it", async (t) => {
  const f = await fixture(); t.after(() => f.sqlite.close()); await f.allow();
  await f.completed(); await f.completed();
  const data = { requestId: crypto.randomUUID(), quickText: "画面の修正\nprivate user text" };
  const starts: string[] = [];
  const create = () => saveRequest(f.db, f.owner, data, undefined, (id) => starts.push(id));
  const task = await create();
  assert.equal(task.hayate, "classifying");
  assert.equal((await create()).id, task.id);
  assert.deepEqual(starts, [task.id]);
  assert.deepEqual((await listIntake(f.db, f.triage)).requests, []);
  assert.equal(task.assignedAgentId, null);
  await runHayate(f.db, f.owner, task.id, async (summary) => {
    assert.deepEqual(summary, { topics: ["interface"], candidates: [{ alias: "c1", relatedCompletions: 2 }] });
    return recommend;
  });
  const saved = await detail(f.db, f.owner, task.id);
  assert.equal(saved.hayate, null);
  assert.equal(saved.assignedAgentId, f.runner.agentId);
  assert.equal(saved.assignmentVersion, 1);
  assert.equal(saved.description, data.quickText);
  assert.match(saved.intakeRoutingReason!, /ハヤテ/);
  assert.deepEqual(saved.events, []);
  await assert.rejects(recordEvent(f.db, f.backup, task.id, "claim", {}));
  await recordEvent(f.db, f.runner, task.id, "claim", {});
  assert.equal((await detail(f.db, f.owner, task.id)).status, "in_progress");
});

test("Hayate respects manual assignment and edits, releases abstentions and expired work", async (t) => {
  const f = await fixture(); t.after(() => f.sqlite.close()); await f.allow();
  const create = () => saveRequest(f.db, f.owner, { requestId: crypto.randomUUID(), quickText: "表示の変更" }, undefined, () => {});
  const weak = await create();
  let calls = 0;
  await runHayate(f.db, f.owner, weak.id, async () => { calls++; return recommend; });
  assert.equal(calls, 0);
  assert.equal((await detail(f.db, f.owner, weak.id)).hayate, "manual");
  await f.completed(); await f.completed();
  const local = await create();
  await runHayate(f.db, f.owner, local.id);
  assert.equal((await detail(f.db, f.owner, local.id)).assignedAgentId, f.runner.agentId);
  for (const scenario of ["assign", "clear", "edit", "failed", "reject", "expire", "tie"]) {
    const task = await create();
    await runHayate(f.db, f.owner, task.id, async () => {
      if (scenario === "assign" || scenario === "clear")
        await assignTask(f.db, f.owner, task.id, { agentId: scenario === "assign" ? f.backup.agentId : null, assignmentVersion: 0 });
      if (scenario === "edit")
        await saveRequest(f.db, f.owner, { title: "修正済み", requestVersion: task.requestUpdatedAt!.getTime() }, task.id);
      if (scenario === "failed") throw Error("private");
      if (scenario === "reject") return { candidate: "abstain", reason: "insufficient_evidence" };
      if (scenario === "expire") f.sqlite.prepare("UPDATE task SET hayate_until=1 WHERE id=?").run(task.id);
      if (scenario === "tie") { await f.completed(f.backup); await f.completed(f.backup); }
      return recommend;
    });
    const saved = await detail(f.db, f.owner, task.id);
    assert.equal(saved.assignedAgentId, scenario === "assign" ? f.backup.agentId : null, scenario);
    assert.notEqual(saved.hayate, "classifying", scenario);
    if (scenario === "expire" || scenario === "failed" || scenario === "reject")
      assert.ok((await listIntake(f.db, f.triage)).requests.some((r) => r.id === task.id));
  }
});
