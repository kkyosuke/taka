const tasks = [
  [
    [
      128,
      "API の稼働チェック",
      "応答時間とエラー率を確認し、前回との差分をまとめる。",
      0,
      "",
      "11:00",
    ],
    [
      127,
      "リリースノートの作成",
      "今週マージされた変更を利用者向けに整理する。",
      0,
      "",
    ],
  ],
  [
    [
      126,
      "テスト失敗の原因調査",
      "失敗した 3 件のうち 2 件を再現。残り 1 件のログを解析中です。",
      1,
      "10:28",
    ],
    [
      125,
      "モバイル表示の調整",
      "カードの余白を調整しました。小さい画面で表示を確認中です。",
      2,
      "10:19",
    ],
    [
      124,
      "依存ライブラリの点検",
      "更新候補 8 件の互換性を確認しています。",
      3,
      "10:12",
      "10:00",
    ],
  ],
  [
    [
      123,
      "日次コードレビュー",
      "残りの自動生成ファイル 4 件もレビュー対象に含めますか？",
      2,
      "10:24",
      "09:00",
    ],
    [
      122,
      "通知ルールの設定",
      "確認待ちが 30 分続いたら、チーム全員に通知しますか？",
      1,
      "10:06",
    ],
  ],
  [
    [
      121,
      "週次レポートの集計",
      "先週の完了 32 件を担当別に集計しました。",
      3,
      "10:21",
      "10:00",
    ],
    [
      120,
      "ログイン画面の修正",
      "入力エラーの表示を修正し、全テストが通りました。",
      1,
      "09:52",
    ],
    [
      119,
      "ドキュメントのリンク確認",
      "全 48 件のリンクを確認。リンク切れはありません。",
      2,
      "09:38",
      "09:00",
    ],
  ],
];
const names = ["担当未定", "Codex", "Claude Code", "Gemini CLI"],
  colors = ["#8392a8", "#162747", "#cf643d", "#5865de"];
const states = [
  ["未着手", "#dfe6ef", "#536683", ""],
  ["進行中", "#d8e8ff", "#145bce", "M12 2a10 10 0 0 1 0 20Z"],
  ["確認待ち", "#ffeab0", "#ad6a00", "M9 9a3 3 0 1 1 5 2l-2 2v1M12 17v.1"],
  ["完了", "#cceee4", "#078362", "M7 12l3 3 7-7"],
];
const rows = tasks
  .flatMap((group, k) =>
    group.map(([id, title, text, a, time, due]) => ({
      id,
      title,
      text,
      a,
      time,
      due,
      k,
    })),
  )
  .sort(
    (a, b) =>
      Number(b.k === 2) - Number(a.k === 2) || b.time.localeCompare(a.time),
  );
const byId = (id) => rows.find((r) => r.id === id);
const hourly = Array.from({ length: 24 }, (_, h) => {
  if (h === 11) return byId(128);
  const hour = String(h).padStart(2, "0");
  const done = h <= 10;
  return {
    id: 200 + h,
    title: byId(128).title,
    due: hour + ":00",
    k: done ? 3 : 0,
    a: done ? 1 : 0,
    time: done ? hour + ":03" : "",
    text: done ? "応答時間、エラー率ともに正常範囲です。" : byId(128).text,
  };
});
const plans = [
  { when: "毎時 00 分", next: "11:00", runs: hourly },
  { when: "毎日 09:00", next: "明日 09:00", runs: [byId(123)] },
  { when: "毎日 10:00", next: "明日 10:00", runs: [byId(124)] },
  { when: "毎週月曜 10:00", next: "6/23 10:00", runs: [byId(121)] },
  {
    when: "毎日 09:00",
    title: byId(119).title,
    runs: [byId(119)],
    paused: true,
  },
];
const allRuns = plans.flatMap((plan) => plan.runs);
const completed = (runs) => runs.filter((r) => r.k === 3).length;
const count = (k) => allRuns.filter((r) => r.k === k).length;

const questions = rows.filter((r) => r.k === 2);
const findTask = (id) => byId(id) || allRuns.find((r) => r.id === id);

// W02 and W04 share the same reports for each open question.
byId(123).reports = [
  ["09:02", "昨日の変更 12 件のレビューを開始しました。"],
  ["10:15", "手動で編集された 8 件を確認しました。指摘事項はありません。"],
];
byId(123).progress = { label: "レビュー済み", value: 8, total: 12 };
byId(122).reports = [
  [
    "09:35",
    "確認待ちのタスクを見落とさないよう、通知先と送信のタイミングを確認しています。",
  ],
  [
    "09:58",
    "現在の通知先は担当者のみです。30 分経過後に送るリマインダーの文面を用意しました。",
  ],
];
