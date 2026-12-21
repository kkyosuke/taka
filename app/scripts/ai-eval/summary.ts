import { gatewayModel } from "../../src/server/ai-usage.ts";
import { scenarios } from "./cases.ts";
import { priceNotes, total, type Sample } from "./cost.ts";
import { maxCalls } from "./gemini.ts";

export type Result = {
  label: string; expect: string; actual: string; pass: boolean;
  group: "会話" | "担当振り分け"; samples: Sample[];
};
export type Report = { rows: Result[]; calls: number; failure: string };

const actions = new Map([
  ["ask_user", "対象を聞き返す"], ["propose_task", "作成を提案"], ["get_task", "詳細を取得"],
  ["search_tasks", "タスクを検索"], ["aggregate_tasks", "件数を集計"], ["文章", "文章で回答"],
  ["c1", "候補1を推薦"], ["abstain", "推薦を見送る"],
]);

function verdict(row: Result) {
  if (row.pass) return "✅ 合格";
  if (row.actual === row.expect) return "⚠️ 引数・結果";
  return "⚠️ 要確認";
}

function tokenRow(label: string, s: ReturnType<typeof total>) {
  const tokens = [s.input, s.cached, s.output, s.thoughts]
    .map(n => s.measured ? n.toLocaleString("en-US") : "—").join(" | ");
  return `| ${label} | ${tokens} |`;
}

export function report({ rows, calls, failure }: Report) {
  const issues = rows.filter(row => !row.pass);
  const passed = rows.length - issues.length;
  const skipped = scenarios.length - rows.length;
  const percent = (100 * passed / (rows.length || 1)).toFixed(1).replace(/\.0$/, "");
  const score = rows.length ? `**${percent}%**（${passed}/${rows.length}）` : "—";
  const samples = rows.flatMap(row => row.samples);
  const usage = total(samples);
  const chat = rows.filter(row => row.group === "会話").flatMap(row => row.samples);
  const measured = chat.filter(sample => sample !== undefined);
  const hits = measured.filter(sample => sample.cached > 0).length;
  const status = failure ? "🔴 評価中断" : issues.length ? "🟡 要確認" : "🟢 全件合格";
  const lines = [
    `## ハヤテの評価　${status}`, "",
    "| 合格率（実行分） | Gemini 概算（USD） |",
    "| ---: | ---: |",
    `| ${score} | **${usage.cost}** |`, "",
    `要確認 ${issues.length} 件　未実行 ${skipped} 件　API ${calls}/${maxCalls} 回`, "",
  ];
  if (failure) lines.push(`> **中断理由**　${failure}`, "");
  if (measured.length) {
    lines.push(`会話の入力キャッシュ　計測できた ${measured.length} 回中 ${hits} 回で再利用（${total(measured).cached.toLocaleString("en-US")} トークン）`, "");
  }
  if (usage.priced < calls) {
    lines.push(`> 費用を算出できたのは ${usage.priced}/${calls} 回です。使用量不明 ${calls - usage.measured} 回、単価不明 ${usage.measured - usage.priced} 回を金額から除外しました。`, "");
  }
  if (issues.length) {
    lines.push("### 確認が必要なケース", "", "| ケース | 期待 | 実際 |", "| --- | --- | --- |");
    for (const row of issues) {
      const expected = actions.get(row.expect) ?? row.expect;
      const actual = actions.get(row.actual) ?? row.actual;
      const detail = row.actual === row.expect ? "（引数・結果が不一致）" : "";
      lines.push(`| ${row.label} | ${expected} | ${actual}${detail} |`);
    }
    lines.push("");
  }
  if (calls) {
    const groups = new Map<string, ReturnType<typeof total>>();
    for (const group of ["会話", "担当振り分け"] as const) {
      const items = rows.filter(row => row.group === group);
      if (items.length) groups.set(group, total(items.flatMap(row => row.samples)));
    }
    groups.set("**合計**", usage);
    lines.push("### Gemini API の利用量と費用", "",
      "| 用途 | API 回数 | 概算（USD） |", "| --- | ---: | ---: |",
      ...[...groups].map(([label, s]) => `| ${label} | ${s.calls} | ${s.cost} |`), "",
      "[標準料金](https://ai.google.dev/gemini-api/docs/pricing)での概算です。無料枠や契約割引は反映していません。", "",
      "<details><summary>トークンの内訳とモデル単価</summary>", "",
      `トークン数は計測できた ${usage.measured}/${calls} 回の合計です。`, "",
      "| 用途 | 通常入力 | キャッシュ入力 | 応答 | 思考 |", "| --- | ---: | ---: | ---: | ---: |",
      ...[...groups].map(([label, s]) => tokenRow(label, s)), "",
      `指定モデル　\`${gatewayModel}\``, "", ...priceNotes(samples), "",
      "</details>", "");
  }
  if (rows.length) {
    lines.push(`<details><summary>実行した ${rows.length} ケースの判定と費用</summary>`, "",
      "| 判定 | ケース | 期待 | 実際 | API 回数 | 概算（USD） | キャッシュ入力 |", "| --- | --- | --- | --- | ---: | ---: | ---: |");
    for (const row of rows) {
      const stats = total(row.samples);
      const cached = stats.measured ? stats.cached.toLocaleString("en-US") : "—";
      lines.push(`| ${verdict(row)} | ${row.label} | ${row.expect} | ${row.actual} | ${stats.calls} | ${stats.cost} | ${cached} |`);
    }
    lines.push("", "</details>", "");
  }
  const level = failure ? "error" : issues.length ? "warning" : "notice";
  const header = `ハヤテの実モデル評価　合格 ${passed}/${scenarios.length}、要確認 ${issues.length}、未実行 ${skipped}、API ${calls}/${maxCalls} 回、概算 ${usage.cost}`;
  return { summary: lines.join("\n"), annotation: `::${level}::${header} ${failure}`.trimEnd() };
}
