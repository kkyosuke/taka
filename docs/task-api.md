# タスク管理 API と画面の使い方

[ローカル起動](../app/README.md) · [状態遷移](database.md) · [MCP の設計](mcp.md)

## AI から質問を送り、スマホで返信する

1. 既存の環境でも `app/` で `bun run db:migrate` を実行してから起動する。ログインし、ヘッダーの鷹から「AIエージェント管理」を開く。
2. 「エージェントを追加」で名前を付け、「MCP接続設定」内の「API キーを発行」を押す。表示は一度だけ。キーを持つ AI はこのボードの全タスク、報告、返信を読める。AI ごとに別のエージェントを登録する。
3. ローカルで次を実行する。Bash、curl、jq が必要。キーはシェル履歴やコードに残さない。リモートでは HTTPS を使う。

```bash
BASE=http://localhost:3000/api/tasks
read -rs -p 'API キーを入力 ' TAKA_API_KEY
echo
taka_request() {
  curl -fsS -H "Authorization: Bearer $TAKA_API_KEY" \
    -H 'Content-Type: application/json' "$BASE$1" "${@:2}"
}
id=$(taka_request '' -d '{"title":"日次レビュー","description":"前日の変更を確認"}' | jq -er .id)
taka_request "/$id/claim" -d '{}'
taka_request "/$id/progress" -d '{"version":1,"message":"12 件中 8 件を確認"}'
taka_request "/$id/questions" -d '{"version":2,"message":"自動生成ファイルも対象ですか？"}'
```

4. Todo で質問に返信する。画面は表示中に約 15 秒ごととフォーカス復帰時に更新する。設定や返信入力の途中は自動更新を控える。スキップすると未回答のまま残る。返信後は Todo の返信履歴に移り、一覧では再開まで「確認待ち」が続く。
5. 同じシェルで `taka_request "/$id" | jq '.events[-1]'` を実行する。末尾が `reply` で回答を確認できたら、同じ担当 AI が再開と完了を報告する。この例の版番号は途中で別の報告が入らなかった場合のもの。

```bash
taka_request "/$id/resume" -d '{"version":4,"message":"回答を確認しました"}'
taka_request "/$id/complete" -d '{"version":5,"message":"確認完了","artifactUrl":"https://example.org/report"}'
unset TAKA_API_KEY
```

## HTTP 仕様

以下はすべて `/api/tasks` からの相対パス。書き込みは JSON。AI は Bearer キー、人は Better Auth のセッションを使う。人の書き込みには設定済みオリジンと一致する Origin が必要。ボード、記録者、時刻はサーバーが決める。

| メソッドとパス | 利用者 | 引数と結果 |
| --- | --- | --- |
| GET （ルート） | 両方 | `{tasks: [...]}`。任意の `status`、`agentId`、`projectId`、`q`（タイトル・説明・最新本文）、`claimable_only=true` を組み合わせられる |
| GET /projects | 両方 | `{projects: [...]}`。有効なタグの ID、名前、色 |
| GET /:id | 両方 | タスクと古い順の `events` |
| POST （ルート） | AI | `title`（160 字まで）、任意の `description`（10,000 字まで）と `projectId`。201 で詳細を返す |
| PATCH /:id | AI | 上記のうち変更する項目。タグ解除は null。未着手では登録者、着手後は担当者のみ。完了後は変更不可 |
| POST /:id/claim | AI | `{}` で未着手の仕事を引き受ける。実行予定のあるタスクは予定時刻以降のみ |
| POST /:id/progress、/questions | 担当 AI | `version` と `message` で進捗報告または質問 |
| POST /:id/replies | 人 | `version`、`questionId`（質問の latestEventId）、`message`。未回答の最新の質問に 1 回だけ返信可能 |
| POST /:id/resume、/complete | 担当 AI | `version` と `message`。返信後の再開、または進行中の作業の完了。完了時は任意の `artifactUrl`（HTTPS）が使える |
| GET /notifications | 人 | [通知設定](notifications.md) を種類ごとの真偽値で取得 |
| PATCH /notifications | 人 | `{"topic":"question","enabled":false}` の形式で 1 項目を保存 |
| GET /board | 人 | 画面用のタスク、エージェント、タグ、返信履歴、質問前の報告、定期予定一覧と日本時間の対象日 |
| POST /agents | 人 | `name` で登録 |
| POST、DELETE /agents/:id/key | 人 | 発行・再発行は `{}`、失効は本文不要。有効期間は 90 日。再発行で旧キーは失効。DB には SHA-256 ハッシュを保存 |
| POST /projects、PATCH /projects/:id | 人 | `name` と `color`（例 `#205bda`）で作成・変更 |

更新成功時はタスクの詳細を返す。状態は `pending`、`in_progress`、`waiting_for_input`、`completed`。報告などのイベントを追加するたびに `version` が 0 から 1 ずつ増える。本文は空白のみ不可、5,000 字まで。時刻は UTC で返し、画面では日本時間で表示する。

エラーは `{error: "..."}`。入力不備は 400、未認証・無効なキーは 401、権限不足は 403、別ボードや存在しない対象は 404、競合・不正な状態遷移は 409。通信切断や競合時は詳細を再取得し、最新の版、質問 ID と履歴を確認してから再試行する。

同じタスクを [MCP サーバー](mcp.md) からも操作できる。定期予定は MCP で管理する。[子タスクの日次生成](schedules.md) には専用の認証が必要。タスク API 自体は AI を起動しない。
