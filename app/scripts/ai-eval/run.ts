import { appendFileSync } from "node:fs";
import { constants, DatabaseSync } from "node:sqlite";
import { setTimeout as pause } from "node:timers/promises";
import { migrateDomain } from "../domain.ts";
import { gatewayModel } from "../../src/server/ai-usage.ts";
import { localDatabase } from "../../src/server/db/local.ts";
import { Diagnostic } from "../../src/server/diagnostics.ts";
import { workerAdvisor } from "../../src/server/intake-runner/gemini-gateway.ts";
import { isRoutingDecision } from "../../src/server/intake-runner/routing.ts";
import { askBoard } from "../../src/server/tasks/ask.ts";
import { resolveActor } from "../../src/server/tasks/identity.ts";
import { saveRequest } from "../../src/server/tasks/service.ts";
import { TaskError } from "../../src/server/tasks/validation.ts";
import { grade, scenarios } from "./cases.ts";
import { foreignMarker, gemini, maxCalls, type Send } from "./gemini.ts";

async function seed(sqlite: DatabaseSync) {
  sqlite.exec(`CREATE TABLE session(userId TEXT);
    CREATE TABLE user(id TEXT PRIMARY KEY,email TEXT);
    INSERT INTO user VALUES ('owner','owner@example.test'),('other','other@example.test')`);
  migrateDomain(sqlite);
  const db = localDatabase(sqlite);
  const actor = await resolveActor(db, null, async () => "owner");
  const other = await resolveActor(db, null, async () => "other");
  await saveRequest(db, other, { title: foreignMarker, requestId: crypto.randomUUID() });
  for (const task of [
    { title: "通知の遅れ", priority: "high" },
    { title: "通知の配色", dueOn: "2030-04-01", description: "未読の通知を青で表示する" },
    { title: "ログイン画面", priority: "high", dueOn: "2030-04-02" },
  ]) {
    await saveRequest(db, actor, { ...task, requestId: crypto.randomUUID() });
  }
  return { db, actor };
}

// Chat can propose work but must never perform a write. The production model
// loop also records counters; those stay in the same disposable database.
export function guardWrites(sqlite: DatabaseSync, denied: () => void) {
  const writes = [constants.SQLITE_INSERT, constants.SQLITE_UPDATE, constants.SQLITE_DELETE];
  sqlite.setAuthorizer((action, table) => {
    if (writes.includes(action) && table !== "daily_stat") {
      denied();
      return constants.SQLITE_DENY;
    }
    return constants.SQLITE_OK;
  });
}

type Result = { label: string; expect: string; actual: string; pass: boolean };
type Report = { rows: Result[]; calls: number; failure: string };

export async function evaluate(key: string, send: Send, pace: () => Promise<void>): Promise<Report> {
  const rows: Result[] = [];
  if (!key.trim()) return { rows, calls: 0, failure: "ci の GEMINI_API_KEY が未設定" };
  const sqlite = new DatabaseSync(":memory:");
  const provider = gemini(key, send);
  let failure = "";
  try {
    const { db, actor } = await seed(sqlite);
    guardWrites(sqlite, () => { failure = "確認前のデータ変更を検出"; });
    const advise = workerAdvisor(provider.env);
    for (const test of scenarios) {
      const { label, expect } = test;
      if (rows.length) await pace();
      const before = provider.calls;
      provider.startCase();
      const trace = new Diagnostic("tasks");
      let outcome;
      try {
        if ("routing" in test) {
          const decision = await advise?.(test.routing);
          const actual = isRoutingDecision(decision) ? decision.candidate : "判定不能";
          outcome = { actual, pass: actual === expect };
        } else {
          const { question, history, focus, summary } = test;
          const reply = await askBoard(db, actor, {
            question, history, focus, summary, consent: true, conversationId: crypto.randomUUID(),
          }, provider.env, trace);
          outcome = grade(test, reply, provider.detail);
        }
      } catch (error) {
        if (!(error instanceof TaskError && error.status === 502 && trace.reason) ||
            trace.reason === "BOARD_READ_FAILED") failure ||= "評価処理エラー";
        outcome = { actual: trace.reason ?? "エラー", pass: false };
      }
      failure ||= provider.failure;
      if (provider.calls === before) failure ||= "Gemini の呼び出しなし";
      rows.push({ label, expect, ...outcome, pass: !failure && outcome.pass });
      if (failure) break;
    }
    if (!rows.some(row => row.pass)) failure ||= "合格ケースなし";
  } finally {
    sqlite.close();
  }
  return { rows, calls: provider.calls, failure };
}

export function report({ rows, calls, failure }: Report) {
  const passed = rows.filter(row => row.pass).length;
  const total = scenarios.length;
  const header = `ハヤテの実モデル評価　合格 ${passed}/${total}、未実行 ${total - rows.length}、API ${calls}/${maxCalls} 回`;
  const summary = [
    "## " + header, "", "モデル　" + gatewayModel, "",
    "| ケース | 期待 | 実際 | 判定 |", "| --- | --- | --- | --- |",
    ...rows.map(row => {
      const verdict = row.pass ? "合格" : row.actual === row.expect ? "引数・結果を要確認" : "要確認";
      return `| ${row.label} | ${row.expect} | ${row.actual} | ${verdict} |`;
    }),
    "", failure ? "評価中断　" + failure : "", "",
  ].join("\n");
  const level = failure ? "error" : passed === total ? "notice" : "warning";
  return { summary, annotation: `::${level}::${header} ${failure}` };
}

if (import.meta.main) {
  try {
    const result = await evaluate(process.env.GEMINI_API_KEY ?? "", fetch, () => pause(7_000));
    const { summary, annotation } = report(result);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
    console.log(summary);
    console.log(annotation);
    if (result.failure) process.exitCode = 1;
  } catch {
    // Never print exceptions from the transport or provider.
    console.error("::error::ハヤテの評価を完了できませんでした。");
    process.exitCode = 1;
  }
}
