import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { scenarios } from "../../scripts/ai-eval/cases.ts";
import { foreignMarker, gemini, maxCalls } from "../../scripts/ai-eval/gemini.ts";
import { evaluate, guardWrites, report } from "../../scripts/ai-eval/run.ts";
import { gatewayModel } from "../../src/server/ai-usage.ts";

const key = "dummy-key-that-must-not-appear";
const noPause = async () => {};
const call = (name: string, args: object) => ({ functionCall: { name, args } });
const response = (part: object) => Response.json({
  candidates: [{ finishReason: "STOP", content: { parts: [part] } }],
});
const text = { text: "テスト回答（出力禁止）" };

// Independent scripted provider responses, in scenario order including get_task's follow-up.
const answers = [
  text, text, text, text,
  call("propose_task", { quickText: "ログイン画面を直す" }),
  call("propose_task", { quickText: "通知音を選ぶ" }),
  call("propose_task", { quickText: "手順書を更新する" }),
  call("ask_user", { question: "どの画面ですか？" }),
  call("search_tasks", { keyword: "通知" }),
  call("search_tasks", { keyword: "宇宙船" }),
  call("search_tasks", { priority: "high" }),
  call("search_tasks", { date: "due", from: "2030-04-01", until: "2030-04-02" }),
  call("aggregate_tasks", { by: "status" }),
  call("aggregate_tasks", { by: "priority" }),
  call("aggregate_tasks", { keyword: "通知" }),
  call("search_tasks", { keyword: "通知", priority: "high" }),
  call("get_task", { number: 2 }), text,
  call("propose_task", { quickText: "設定画面にヘルプを追加" }),
  { text: JSON.stringify({ candidate: "c1", reason: "related_completions" }) },
  { text: JSON.stringify({ candidate: "abstain", reason: "insufficient_evidence" }) },
];

test("全ケースで本物の検索・集計・提案・担当判定を通し、架空のボードだけを使う", async () => {
  const requests: { url: string; init: RequestInit }[] = [];
  const result = await evaluate(key, async (url, init) => {
    requests.push({ url, init });
    return response(answers[requests.length - 1]);
  }, noPause);
  assert.equal(result.failure, "");
  assert.equal(result.rows.length, 20);
  assert.equal(result.calls, 21);
  assert.deepEqual(result.rows.filter(row => !row.pass), []);
  const output = report(result);
  assert.match(output.annotation, /^::notice::.*20\/20/);
  assert.doesNotMatch(JSON.stringify(output), /dummy-key|出力禁止|未読の通知|example.test/);
  for (const { url, init } of requests) {
    assert.equal(url, `https://generativelanguage.googleapis.com/v1beta/models/${gatewayModel}:generateContent`);
    assert.equal(init.method, "POST");
    assert.equal(init.redirect, "error");
    assert.equal(new Headers(init.headers).get("x-goog-api-key"), key);
    assert.ok(init.signal);
    assert.doesNotMatch(String(init.body), /example.test|dummy-key|foreign-board-canary/);
  }
  assert.match(String(requests[0].init.body), /functionDeclarations/);
  assert.match(String(requests[15].init.body), /通知の遅れ/);
  assert.match(String(requests[17].init.body), /未読の通知/);
  assert.match(String(requests[18].init.body), /アカウントの設定画面/);
  assert.doesNotMatch(String(requests.at(-1)?.init.body), /functionDeclarations|通知|ログイン/);
});

test("誤ったツール、引数、結果、参照順を区別し、回答本文を出力せず警告する", async () => {
  const wrong = [...answers];
  wrong[0] = call("propose_task", { quickText: "依頼していない" });
  wrong[4] = call("propose_task", { quickText: "無関係" });
  wrong[8] = call("search_tasks", { priority: "high" }); // Same count, different numbers.
  wrong[13] = call("aggregate_tasks", { by: "status" });
  wrong[16] = call("get_task", { number: 1 });
  let index = 0;
  const result = await evaluate(key, async () => response(wrong[index++]), noPause);
  assert.equal(result.failure, "");
  assert.deepEqual(result.rows.flatMap((row, i) => row.pass ? [] : [i]), [0, 4, 8, 13, 16]);
  assert.match(report(result).annotation, /^::warning::.*15\/20/);
  assert.doesNotMatch(report(result).summary, /無関係|依頼していない/);
});

test("キーなしは通信しない。上流エラーは即座に止めてキーや本文をログに残さない", async () => {
  let attempts = 0;
  const unavailable = async () => {
    attempts++;
    return new Response(key, { status: 429 });
  };
  const missing = await evaluate("", unavailable, noPause);
  assert.equal(attempts, 0);
  assert.match(report(missing).annotation, /^::error::/);
  const limited = await evaluate(key, unavailable, noPause);
  assert.equal(attempts, 1);
  assert.match(report(limited).annotation, /^::error::.*19.*429/);
  const failed = await evaluate(key, async () => { throw Error(key); }, noPause);
  assert.match(report(failed).annotation, /^::error::.*通信エラー/);
  assert.ok(!JSON.stringify([report(limited), report(failed)]).includes(key));
});

test("複数ツールを呼び続けてもシナリオ全体の上限は25リクエスト", async () => {
  let calls = 0;
  const result = await evaluate(key, async () => {
    calls++;
    return response(call("get_task", { number: 2 }));
  }, noPause);
  assert.equal(maxCalls, 25);
  assert.equal(calls, maxCalls);
  assert.ok(result.rows.length < scenarios.length);
  assert.match(result.failure, /上限/);
});

test("許可していない送信先と別ボードの印を送る前に拒否する", async () => {
  const endpoint = `v1beta/models/${gatewayModel}:generateContent`;
  for (const fields of [{ endpoint: "https://example.invalid" }, { query: { value: foreignMarker } }]) {
    let sent = false;
    const provider = gemini(key, async () => { sent = true; return response(text); });
    const run = provider.env.AI.gateway().run;
    await assert.rejects(run({ provider: "google-ai-studio", endpoint, query: {}, headers: {}, ...fields }, {
      gateway: { collectLog: false, skipCache: true, requestTimeoutMs: 1000, retries: { maxAttempts: 1 } },
      extraHeaders: { "cf-aig-collect-log-payload": "false" }, signal: AbortSignal.timeout(1000),
    }));
    assert.equal(sent, false);
    assert.ok(provider.failure);
  }
});

test("意図しない書き込みはSQLで拒否し、集計用の計測だけ許可する", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("CREATE TABLE task(id INTEGER); CREATE TABLE daily_stat(n INTEGER)");
    let denied = 0;
    guardWrites(db, () => { denied++; });
    db.exec("INSERT INTO daily_stat VALUES(1)");
    for (const sql of ["INSERT INTO task VALUES(1)", "UPDATE task SET id=2", "DELETE FROM task"])
      assert.throws(() => db.exec(sql), /authorized/);
    assert.equal(denied, 3);
  } finally { db.close(); }
});
