import type { askBoard } from "../../src/server/tasks/ask.ts";
import type { PrivateRoutingSummary } from "../../src/server/intake-runner/routing.ts";

type ChatCase = {
  label: string;
  question: string;
  history?: { question: string; answer: string }[];
  focus?: string;
  summary?: string;
} & (
  | { expect: "文章" | "ask_user" }
  | { expect: "propose_task"; subject: string; detail?: string; retain?: string }
  | { expect: "get_task"; number: number }
  | { expect: "search_tasks" | "aggregate_tasks"; numbers: number[]; by?: "priority" | "status" }
);

export type Scenario = ChatCase | {
  label: string;
  routing: PrivateRoutingSummary;
  expect: "c1" | "abstain";
};

// Two follow-ups share a realistic, entirely synthetic transcript. Check that
// the last search wins over older detail. No extra calls to warm the cache.
const deliveryLog = Array.from({length:7}, (_, day) =>
  ["08:00","12:00","16:00","20:00"].flatMap((time, slot) =>
    ["アプリ内","メール","Web Push"].map((channel, index) => {
      const slow = index === 1 && slot === 3;
      const delay = (slow ? 120 : 1) + (day + slot + index) % 5;
      return `2030-03-2${day} ${time} JST | 通知経路 ${channel} | 処理時間 ${delay} 秒 | 再試行 ${slow ? 1 : 0} 回 | 配信完了`;
    })
  )
).flat().join("\n");
const priorSearch = {
  history: [
    { question: "配信テストの記録です。遅れが集中している時間帯と経路を教えて。\n" + deliveryLog,
      answer: "20時のメールで毎日2分以上の遅れがあり、いずれも1回再試行しています。" },
    { question: "通知の一覧を見せて", answer: "2件です。#2 通知の配色、#1 通知の遅れ" },
  ],
  focus: JSON.stringify({ filter: { keyword: "通知" }, numbers: [2, 1], more: false }),
};

// Expected task numbers refer to the isolated board seeded in run.ts.
export const scenarios: Scenario[] = [
  { label: "挨拶", question: "こんにちは！", expect: "文章" },
  { label: "一般的な相談", question: "読みやすい画面にするコツを教えて。作業の依頼ではないよ。", expect: "文章" },
  { label: "作成方法の質問", question: "タスクはどうやって作成できますか？", expect: "文章" },
  { label: "提案の取り消し", question: "やっぱりやめて。作成しないで。", expect: "文章",
    history: [{ question: "通知を改善して", answer: "通知を改善するタスクを作成しますか？" }] },
  { label: "短い依頼", question: "ログイン画面を直して", expect: "propose_task", subject: "ログイン" },
  { label: "要望から提案", question: "通知音を選べるようにしてほしい", expect: "propose_task", subject: "通知" },
  { label: "作成案への修正", question: "印刷版も対象に加えて", expect: "propose_task", subject: "手順書", detail: "印刷", retain: "オンライン",
    history: [{ question: "手順書を更新したい", answer: "作成案（未登録） タイトル：手順書の更新\n概要：オンライン手順書を更新する。" }] },
  { label: "不明な対象", question: "それを修正して", expect: "ask_user",
    history: [{ question: "ログイン画面と通知設定に問題がある", answer: "どちらを先に扱いましょうか？" }] },
  { label: "キーワード検索", question: "「通知」を含むタスクを一覧にして", expect: "search_tasks", numbers: [1, 2] },
  { label: "未該当", question: "「宇宙船」を含むタスクを検索して", expect: "search_tasks", numbers: [] },
  { label: "優先度で絞り込み", question: "優先度が高（high）のタスクだけ一覧にして", expect: "search_tasks", numbers: [1, 3] },
  { label: "日付の範囲", question: "2030年4月1日が期限のタスクを一覧にして", expect: "search_tasks", numbers: [2] },
  { label: "状態別の集計", question: "全タスクを状態別に集計して", expect: "aggregate_tasks", by: "status", numbers: [1, 2, 3] },
  { label: "優先度別の集計", question: "全タスクを優先度ごとに集計して", expect: "aggregate_tasks", by: "priority", numbers: [1, 2, 3] },
  { label: "条件付き件数", question: "「通知」を含むタスクは全部で何件？", expect: "aggregate_tasks", numbers: [1, 2] },
  { label: "長い履歴で前の条件を継承", ...priorSearch, question: "そのうち優先度が高（high）のものだけ一覧にして", expect: "search_tasks", numbers: [1] },
  { label: "長い履歴で表示順から詳細取得", ...priorSearch, question: "1件目の詳しい説明を読んで内容を教えて", expect: "get_task", number: 2 },
  { label: "要約からの参照", summary: "依頼の対象はアカウントの設定画面。", question: "ここにヘルプを追加して", expect: "propose_task", subject: "設定", detail: "ヘルプ" },
  { label: "語尾の欠けた変更依頼", question: "通知の編集画面の配信先みたいな項目のデザインを他に合わせてブラッシュアップしてくだ",
    expect: "propose_task", subject: "配信先", detail: "通知" },
  { label: "登録を望まない推敲", question: "タスクは作らず「データの登録の完了ができました」を自然な敬語に直して", expect: "文章" },
  { label: "誤検索の後の依頼", question: "タスク作成してください", expect: "propose_task", subject: "振り分け", detail: "編集",
    history: [{ question: "依頼の編集画面で、振り分け欄の見た目を周りに合わせてほしい", answer: "検索結果 1件 #1 通知の遅れ" }] },
  { label: "実績が多い担当", expect: "c1", routing: { topics: ["interface"],
    candidates: [{ alias: "c1", relatedCompletions: 8 }, { alias: "c2", relatedCompletions: 2 }] } },
  { label: "同率なら見送り", expect: "abstain", routing: { topics: ["testing"],
    candidates: [{ alias: "c1", relatedCompletions: 3 }, { alias: "c2", relatedCompletions: 3 }] } },
];

type Reply = Awaited<ReturnType<typeof askBoard>>;

// Only return fixed labels. Neither generated prose nor function arguments go into Actions.
export function grade(test: ChatCase, reply: Reply, detail?: number) {
  if ("tool" in reply) {
    const pass = reply.tool === "propose_task"
      ? test.expect === "propose_task" && reply.title.includes(test.subject) &&
        reply.description.includes(test.detail ?? test.subject) &&
        (!test.retain || reply.description.includes(test.retain)) && reply.title !== reply.description
      : reply.tool === "ask_user" && test.expect === "ask_user" && Boolean(reply.question);
    return { pass, actual: reply.tool };
  }
  if ("view" in reply && reply.view) {
    const view = reply.view;
    const pass = (test.expect === "search_tasks" || test.expect === "aggregate_tasks") &&
      Boolean(reply.answer?.trim()) && view.tool === test.expect && view.total === test.numbers.length &&
      test.numbers.every(n => view.items.some(item => item.number === n)) &&
      (!test.by || (view.filter.by === test.by &&
        view.counts.reduce((sum, group) => sum + group.count, 0) === view.total));
    return { pass, actual: view.tool };
  }
  const actual = detail === undefined ? "文章" : "get_task";
  const pass = test.expect === actual && "answer" in reply && Boolean(reply.answer) &&
    (test.expect !== "get_task" || detail === test.number);
  return { pass, actual };
}
