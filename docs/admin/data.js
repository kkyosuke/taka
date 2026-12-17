// Isolated fictional data for the PC preview. Reloading restores this snapshot.
const demo = (() => {
  const people = [
    "佐藤 結衣",
    "鈴木 悠斗",
    "高橋 美咲",
    "田中 蓮",
    "伊藤 さくら",
    "渡辺 大輝",
    "山本 葵",
    "中村 颯太",
    "小林 直樹",
    "加藤 凛",
    "山田 健",
    "斎藤 舞",
  ];
  const date = (days) =>
    new Date(Date.UTC(2026, 5, 30 - days))
      .toISOString()
      .slice(0, 10)
      .replaceAll("-", "/");
  const registrations = Array.from(
    { length: 240 },
    (_, d) =>
      [
        12, 3, 15, 8, 1, 3, 17, 4, 6, 3, 1, 1, 4, 13, 15, 2, 9, 8, 2, 1, 3, 6,
        19, 5, 9, 3, 2, 3, 7, 9,
      ][d % 30],
  );
  let day = 0,
    through = registrations[0];
  const users = Array.from({ length: 1284 }, (_, i) => {
    if (i >= through) through += registrations[++day];
    const status =
      i % 190 === 5 ? "退会済み" : i % 148 === 2 ? "利用停止" : "利用中";
    return {
      id: "U-" + (11284 - i),
      name:
        people[i % people.length] +
        (i >= people.length ? " " + (1 + Math.floor(i / people.length)) : ""),
      email: "user" + (11284 - i) + "@example.com",
      date: date(day),
      status,
      tasks: (i * 17 + 24) % 57,
      agents: status === "利用中" ? (i * 43 + 2) % 4 : 0,
      reason: status === "利用停止" ? "利用規約の確認中" : "",
    };
  });
  const operators = [
    {
      name: "Kyosuke",
      email: "kyosuke@example.com",
      role: "管理者",
      last: "現在のセッション",
    },
    {
      name: "松本 麻衣",
      email: "mai@example.com",
      role: "編集者",
      last: "06/30  14:25",
    },
    {
      name: "木村 隼人",
      email: "hayato@example.com",
      role: "閲覧者",
      last: "06/29  17:42",
    },
  ];
  const notices = [
    {
      title: "7月の定期メンテナンスについて",
      kind: "メンテナンス",
      status: "下書き",
      author: "Kyosuke",
      date: date(0),
      body: "7月8日（水）午前2時から3時まで、システムのメンテナンスを行います。作業中はログインとタスクの更新を一時停止します。",
    },
    {
      title: "Todo から AI に返信できるようになりました",
      kind: "新機能",
      status: "公開中",
      author: "松本 麻衣",
      date: date(2),
      body: "AI から届いた質問を Todo で確認し、その場で返信できます。すぐに回答できない場合はスキップして後から戻れます。",
    },
    {
      title: "AI エージェント管理画面を追加しました",
      kind: "新機能",
      status: "公開中",
      author: "Kyosuke",
      date: date(8),
      body: "ヘッダーの鷹からエージェントの接続状況を確認できます。",
    },
    {
      title: "利用規約の更新について",
      kind: "お知らせ",
      status: "公開中",
      author: "松本 麻衣",
      date: date(14),
      body: "利用規約の一部を更新しました。",
    },
    {
      title: "6月のメンテナンス完了のお知らせ",
      kind: "メンテナンス",
      status: "公開終了",
      author: "Kyosuke",
      date: date(22),
      body: "定期メンテナンスが完了しました。ご協力ありがとうございました。",
    },
  ];
  const events = [
    ["監査ログ", "お知らせを下書き保存", "Kyosuke", "お知らせ管理"],
    [
      "APIエラー",
      "MCP リクエストがタイムアウト",
      "MCP サーバー",
      "POST /mcp · 504",
    ],
    ["監査ログ", "ユーザーの利用を再開", "松本 麻衣", "U-11284"],
    ["認証エラー", "パスキーの認証に失敗", "認証サービス", "本人確認未完了"],
    ["監査ログ", "運営者の権限を変更", "Kyosuke", "木村 隼人"],
    ["監査ログ", "お知らせを公開", "松本 麻衣", "お知らせ管理"],
    ["APIエラー", "リクエスト数の上限に到達", "タスク API", "GET /tasks · 429"],
    [
      "認証エラー",
      "メール確認コードの有効期限切れ",
      "認証サービス",
      "コード再発行が必要",
    ],
  ];
  const logs = Array.from({ length: 48 }, (_, i) => {
    const [kind, name, by, detail] = events[i % events.length];
    const mins = 896 - i * 19;
    return {
      time:
        date(mins < 0 ? 1 : 0) +
        " " +
        new Date((mins + 1440) * 60000).toISOString().slice(11, 16),
      kind,
      name,
      by,
      detail,
    };
  });
  return { date, registrations, users, notices, operators, logs };
})();
