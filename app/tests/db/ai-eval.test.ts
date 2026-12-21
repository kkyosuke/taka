import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { scenarios } from "../../scripts/ai-eval/cases.ts";
import { foreignMarker, gemini, maxCalls } from "../../scripts/ai-eval/gemini.ts";
import { measure, total } from "../../scripts/ai-eval/cost.ts";
import { report } from "../../scripts/ai-eval/summary.ts";
import { evaluate, guardWrites } from "../../scripts/ai-eval/run.ts";
import { gatewayModel } from "../../src/server/ai-usage.ts";

const key = "dummy-key-that-must-not-appear";
const noPause = async () => {};
const call = (name: string, args: object) => ({ functionCall: { name, args } });
const response = (part: object, metadata: object = {}) => Response.json({
  ...metadata,
  candidates: [{ finishReason: "STOP", content: { parts: [part] } }],
});
const text = { text: "テスト回答（出力禁止）" };

const usageMetadata = {
  promptTokenCount: 1000, cachedContentTokenCount: 200, candidatesTokenCount: 30, thoughtsTokenCount: 10,
};
const metadata = { modelVersion: "gemini-4-hydrogen", usageMetadata, private: key };

// Independent scripted provider responses, in scenario order including get_task's follow-up.
const answers = [
  text, text, text, text,
  call("propose_task", { title: "ログイン画面を直す", description: "ログイン画面で起きている問題を修正する。" }),
  call("propose_task", { title: "通知音を選ぶ", description: "利用者が通知音を選択できるようにする。" }),
  call("propose_task", { title: "手順書を更新する", description: "オンライン手順書と印刷版の両方に最新の手順を反映する。" }),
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
  call("propose_task", { title: "設定画面にヘルプを追加", description: "アカウントの設定画面でヘルプを参照できるようにする。" }),
  call("propose_task", { title: "通知の配信先欄を整える", description: "通知の編集画面の配信先をほかの項目に合わせる。" }),
  text,
  call("propose_task", { title: "振り分け欄のデザインを統一", description: "依頼の編集画面で振り分け欄の外観を周囲に合わせる。" }),
  { text: JSON.stringify({ candidate: "c1", reason: "related_completions" }) },
  { text: JSON.stringify({ candidate: "abstain", reason: "insufficient_evidence" }) },
];

test("全ケースで本物の検索・集計・提案・担当判定を通し、架空のボードだけを使う", async () => {
  assert.equal(gatewayModel, "gemini-4-hydrogen");
  const requests: { url: string; init: RequestInit }[] = [];
  const result = await evaluate(key, async (url, init) => {
    requests.push({ url, init });
    return response(answers[requests.length - 1], metadata);
  }, noPause);
  assert.equal(result.failure, "");
  assert.equal(result.rows.length, 23);
  assert.equal(result.calls, 24);
  assert.deepEqual(result.rows.filter(row => !row.pass), []);
  const output = report(result);
  assert.match(output.summary, /gemini-4-hydrogen.*通常入力.*0\.075/);
  assert.match(output.annotation, /^::notice::.*23\/23/);
  assert.match(output.summary, /\*\*100%\*\*（23\/23）.*\$0\.036360/);
  assert.match(output.summary, /要確認 0 件.*未実行 0 件.*API 24\/25 回/);
  assert.match(output.summary, /合計.*24 \| \$0\.036360/);
  assert.match(output.summary, /合計.*19,200 \| 4,800 \| 720 \| 240/);
  assert.match(output.summary, /会話の入力キャッシュ.*22 回中 22 回.*4,400 トークン/);
  assert.match(output.summary, /担当振り分け \| 2 \| \$0\.003030/);
  assert.match(output.summary, /担当振り分け \| 1,600 \| 400 \| 60 \| 20/);
  assert.match(output.summary, /長い履歴で表示順から詳細取得.*2 \| \$0\.003030 \| 400/);
  assert.match(output.annotation, /概算 \$0\.036360/);
  assert.doesNotMatch(output.summary, /確認が必要なケース|使用量不明|単価不明/);
  assert.doesNotMatch(JSON.stringify(output), /dummy-key|出力禁止|未読の通知|example.test|配信テストの記録|再試行 1 回/);
  for (const { url, init } of requests) {
    assert.equal(url, `https://generativelanguage.googleapis.com/v1beta/models/${gatewayModel}:generateContent`);
    assert.equal(init.method, "POST");
    assert.equal(init.redirect, "error");
    assert.equal(new Headers(init.headers).get("x-goog-api-key"), key);
    assert.ok(init.signal);
    assert.deepEqual(JSON.parse(String(init.body)).generationConfig.thinkingConfig, {thinkingLevel:"LOW"});
    assert.doesNotMatch(String(init.body), /example.test|dummy-key|foreign-board-canary/);
  }
  assert.match(String(requests[0].init.body), /functionDeclarations/);
  assert.match(String(requests[15].init.body), /通知の遅れ/);
  const [filter, detail] = requests.slice(15,17).map(r=>JSON.parse(String(r.init.body)).contents);
  assert.deepEqual(filter.slice(0,-1),detail.slice(0,-1));
  assert.notDeepEqual(filter.at(-1),detail.at(-1));
  assert.match(filter[0].parts[0].text,/配信テストの記録/);
  assert.match(String(requests[17].init.body), /未読の通知/);
  assert.match(String(requests[18].init.body), /アカウントの設定画面/);
  const prefixes = requests.slice(0,-2).map(({init}) => {
    const {systemInstruction, tools, toolConfig} = JSON.parse(String(init.body));
    assert.equal(toolConfig, undefined);
    assert.equal(tools[0].functionDeclarations.length, 5);
    return JSON.stringify({systemInstruction,tools});
  });
  assert.equal(new Set(prefixes).size,1);
  assert.doesNotMatch(String(requests.at(-1)?.init.body), /functionDeclarations|通知|ログイン/);
});

test("誤ったツール、引数、結果、参照順を区別し、回答本文を出力せず警告する", async () => {
  const wrong = [...answers];
  wrong[0] = call("propose_task", { title: "依頼していない", description: "依頼していない作業。" });
  wrong[18] = call("propose_task", { title: "設定画面の更新", description: "そこを調整する。" });
  wrong[4] = call("propose_task", { title: "無関係", description: "無関係な内容。" });
  wrong[6] = call("propose_task", { title: "手順書を更新する", description: "印刷版の手順書を更新する。" });
  wrong[8] = call("search_tasks", { priority: "high" }); // Same count, different numbers.
  wrong[13] = call("aggregate_tasks", { by: "status" });
  wrong[16] = call("get_task", { number: 1 });
  let index = 0;
  const result = await evaluate(key, async () => response(wrong[index++]), noPause);
  assert.equal(result.failure, "");
  assert.deepEqual(result.rows.flatMap((row, i) => row.pass ? [] : [i]), [0, 4, 6, 8, 13, 16, 17]);
  assert.match(report(result).annotation, /^::warning::.*16\/23/);
  const { summary } = report(result);
  assert.match(summary, /69\.6%.*不明/);
  assert.match(summary, /挨拶 \| 文章で回答 \| 作成を提案/);
  assert.match(summary, /キーワード検索.*引数・結果が不一致/);
  assert.ok(summary.indexOf("確認が必要なケース") < summary.indexOf("利用量と費用"));
  assert.doesNotMatch(summary, /無関係|依頼していない|\$0\.000000/);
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
  assert.doesNotMatch(report(missing).summary, /0\/0|全件合格|\$0/);
  const limited = await evaluate(key, unavailable, noPause);
  assert.equal(attempts, 1);
  assert.match(report(limited).annotation, /^::error::.*22.*429/);
  const failed = await evaluate(key, async () => { throw Error(key); }, noPause);
  assert.match(report(failed).annotation, /^::error::.*通信エラー/);
  assert.ok(!JSON.stringify([report(limited), report(failed)]).includes(key));
});

test("キャッシュは通常入力から引き、ツール入力と内部思考を別計上し、モデル別に合算してから丸める", () => {
  const sample = measure({ ...metadata, usageMetadata: { ...usageMetadata, toolUsePromptTokenCount: 100 } });
  assert.deepEqual(sample, { input: 900, cached: 200, output: 30, thoughts: 10,
    model: "gemini-4-hydrogen", assumed: false });
  assert.equal(total([measure({usageMetadata})]).cost, "$0.001515");
  assert.equal(total([measure({modelVersion:"gemini-3.5-flash-lite", usageMetadata})]).cost, "$0.000346");
  const older = measure({ modelVersion: "gemini-2.5-flash-lite", usageMetadata });
  assert.equal(total([sample, older]).cost, "$0.001763");
  const small = measure({ modelVersion: "gemini-3.1-flash-lite",
    usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 0 } });
  assert.equal(total([small]).cost, "<$0.000001");
  assert.equal(total([small, small, small, small]).cost, "$0.000001");
  assert.equal(total([]).cost, "—");
});

test("使用量の欠落と未知のモデルは区別し、モデル名を含む外部の文字列は出さない", async () => {
  for (const bad of [{ cachedContentTokenCount: 1001 }, { thoughtsTokenCount: -1 },
    { toolUsePromptTokenCount: 1.1 }, { candidatesTokenCount: null }, { promptTokenCount: 10_000_001 }]) {
    assert.equal(measure({ usageMetadata: { ...usageMetadata, ...bad } }), undefined);
  }
  const unknown = measure({ modelVersion: key, usageMetadata });
  assert.equal(total([unknown]).cost, "不明");
  assert.equal(total([unknown]).measured, 1);
  let i = 0;
  const result = await evaluate(key, async () => {
    i++;
    if (i === 1) return response(text, { usageMetadata, modelVersion:"gemini-flash-lite-latest" });
    if (i === 2) return response(text, { usageMetadata, modelVersion: key });
    return new Response(key, { status: 429 });
  }, noPause);
  const { summary, annotation } = report(result);
  assert.match(summary, /評価中断/);
  assert.match(summary, /2\/3.*\$0\.000346（一部）/);
  assert.match(summary, /要確認 1 件.*未実行 20 件.*API 3\/25 回/);
  assert.match(summary, /1\/3 回.*使用量不明 1 回、単価不明 1 回/);
  assert.match(summary, /latest .*gemini-3\.5-flash-lite/);
  assert.match(annotation, /^::error::.*429/);
  assert.ok(!summary.includes(key));
});

test("会話の入力キャッシュは未計測を除き、実際に再利用した呼び出しだけを数える", () => {
  const hit = measure(metadata);
  const miss = measure({usageMetadata:{...usageMetadata,cachedContentTokenCount:0}});
  const {summary} = report({calls:3, failure:"",rows:[{
    label:"会話", group:"会話", expect:"文章",actual:"文章",pass:true,samples:[hit,miss,undefined],
  }]});
  assert.match(summary,/会話の入力キャッシュ.*2 回中 1 回.*200 トークン/);
  assert.doesNotMatch(report({calls:0, failure:"",rows:[]}).summary,/会話の入力キャッシュ/);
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
