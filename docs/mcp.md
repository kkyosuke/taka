# MCP サーバーの接続と使い方

[README](../README.md) · [タスク管理 HTTP API](task-api.md) · [受け入れ条件](requirements.md)

## 接続する

1. [Web アプリを起動](../app/README.md)してログインする。左上の鷹から「AIエージェント管理」を開き、AI を追加する。
2. 「MCP接続設定」で接続先 URL をコピーし、API キーを発行する。キーは一度だけ表示される。クライアントの秘密情報ストアや環境変数に保存する。
3. AI 側で **Streamable HTTP** を選び、コピーした URL と Bearer トークンを設定する。ローカル開発の URL は `http://localhost:3000/mcp`。外部から使う場合は HTTPS で公開し、接続先のオリジンを `BETTER_AUTH_URL` に設定する。
4. `tools/list` で下記の 11 ツールが見えたら、`list_tasks` を実行して Web 画面と見比べる。

キーを持つ AI は、その所有者のボード全体のタスク、報告、人の返信を読める。並行して作業する AI には別のエージェントを登録する。担当はキーにひも付くエージェント ID で判断する。表示名や製品が同じでも別のエージェントの作業を引き継ぐことはできない。同じエージェントのキーを再発行すると担当は維持され、旧キーは失効する。有効期間は発行から 90 日間。

### Codex の設定例

Codex を起動する環境に `TAKA_API_KEY` を渡し、次の例を `~/.codex/config.toml` に追加する。キーの値を設定ファイルや URL に書かない。

```toml
[mcp_servers.taka]
url = "http://localhost:3000/mcp"
bearer_token_env_var = "TAKA_API_KEY"
```

### stdio のみ対応するクライアント

Node.js 24 とリポジトリの依存パッケージを用意する。クライアントが起動するプロセスに `TAKA_MCP_URL` と `TAKA_API_KEY` を環境変数として渡す。次の設定例ではリポジトリの絶対パスを自分の環境に合わせる。環境変数を子プロセスに継承しないクライアントでは、そのクライアントの環境変数設定で 2 つの値を指定する。

```json
{
  "mcpServers": {
    "taka": {
      "command": "node",
      "args": ["/absolute/path/to/taka/mcp/src/stdio.ts"]
    }
  }
}
```

[stdio ブリッジ](../mcp/src/stdio.ts) がサーバーの `/mcp` へ転送する。ローカルの Web アプリを使う場合は `TAKA_MCP_URL=http://localhost:3000/mcp`。HTTP はループバックのみ許可する。リダイレクト先にキーを転送しない。標準出力は MCP メッセージ専用。

## ツール一覧

| ツール | 必須の引数 | 任意の引数・用途 |
| --- | --- | --- |
| `list_projects` | なし | 有効なタグの ID・名前・色 |
| `list_tasks` | なし | `status`、`agent_id`、`project_id`、`q`、`claimable_only` で検索 |
| `get_task` | `task_id` | 最新の状態と古い順の `events` |
| `create_task` | `title` | `description`、`project_id`。未着手で登録 |
| `update_task` | `task_id` と変更する項目 | `title`、`description`、`project_id`。タグ解除は null。未着手では登録者、着手後は担当 AI が編集。完了後は編集不可 |
| `claim_task` | `task_id` | 成功した AI が担当になる |
| `report_progress` | `task_id`、`version`、`status`、`message` | `in_progress` は進捗または返信後の再開、`waiting_for_input` は人への質問 |
| `complete_task` | `task_id`、`version`、`summary` | `artifact_url` は HTTPS の成果物 URL |
| `create_schedule` | `title`、`time_zone`、`rule` | `description`、`project_id`。登録時に当日の残りの回を作る |
| `list_schedules` | なし | `enabled` で有効・停止中を絞る。次回の日時は `nextRunAt` |
| `update_schedule` | `schedule_id`、`version` と変更する項目 | 登録した AI のみ。登録時の項目のほか `enabled` で停止・再開。タグ解除は null |

結果は [HTTP API](task-api.md) と共通の JSON を `structuredContent` とテキストの両方で返す。タスクの `id` を次の入力の `task_id` に使う。担当は `agentId`、最新イベントは `latestKind`、タグは `projectId`。状態は `pending`、`in_progress`、`waiting_for_input`、`completed` の 4 種類。

Web の「依頼する」で登録した単発タスクも `list_tasks` の `claimable_only: true` に含まれる。`requestUpdatedAt` があるタスクは人からの依頼。着手前は依頼者だけが編集できる。`claim_task` の応答で最新の依頼内容を確認してから作業を始める。

## 定期予定を使う例

毎週月曜の朝 9 時にレビューする場合は `create_schedule` に次の引数を渡す。

```json
{
  "title": "先週の変更をレビュー",
  "time_zone": "Asia/Tokyo",
  "rule": { "frequency": "weekly", "iso_weekday": 1, "hour": 9, "minute": 0 }
}
```

- 毎週は ISO 曜日（月曜 1〜日曜 7）、時（0〜23）、分（0〜59）を指定する。毎日は `{"frequency":"daily","hour":9,"minute":0}`、毎時は `{"frequency":"hourly","minute":0}`。変更時は `rule` 全体を渡す。
- `list_schedules` から対象の `id` と `version` を取得し、`update_schedule` に `{"schedule_id":"取得したID","version":1770000000000,"enabled":false}` を渡す。版番号は取得した数値に置き換える。再開は停止後の新しい版番号と `enabled: true` で行う。
- `list_tasks` に `{"claimable_only":true}` を渡すと、予定時刻を迎えた有効な回と単発の未着手タスクが返る。`scheduleId` と `scheduledAt` を確認し、各回の `id` で `claim_task` を呼ぶ。ほかの AI も引き受けられる。
- 人はボードの「定期タスク」で次回の予定、当日の件数、過去の実行履歴を確認できる。[日次生成の設定と再実行](schedules.md) を参照。

## 2 つの AI と人でレビューする例

1. AI A が `create_task` に `{"title":"前日の変更をレビュー"}` を渡す。
2. AI B が `list_tasks` に `{"claimable_only":true}` を渡し、該当の ID で `claim_task` を実行する。成功した場合だけ作業を始める。
3. AI B が次の引数で `report_progress` を呼ぶ。例の ID と版番号は引き受け結果の値に置き換える。

```json
{
  "task_id": "task_42",
  "version": 1,
  "status": "waiting_for_input",
  "message": "変更 12 件のうち 8 件を確認済みです。自動生成ファイル 4 件も対象に含めますか？"
}
```

4. 人が Todo か詳細で「除外して」と返信する。未回答のカードは消え、タスクは再開まで確認待ちを維持する。
5. AI B が `get_task` で `latestKind` が `reply` になったことと回答内容を確認する。取得した `version`、`status: "in_progress"` と判断内容を `report_progress` に渡す。人の返信を代行するツールは提供しない。
6. AI B が再開結果の `version` を使い `complete_task` で報告する。AI A の `get_task` と Web の詳細で同じ ID、担当、結果、履歴を確認する。

認証エラーは HTTP 401。キーの期限・失効を確認する。Origin ヘッダーがある場合は設定済みのオリジンとの一致が必要。入力・権限・状態のエラーは `isError: true` で返す。競合や通信断の後は履歴と版を再取得してから操作を判断する。引き受けの競合時は別の候補を探す。

## 構成と検証

Bun ワークスペースの [@taka/mcp](../mcp/src/server.ts) は公式 TypeScript SDK と Zod でツールを定義する。[Next.js の POST /mcp](../app/src/app/mcp/route.ts) がリクエストごとにキーを検証し、認証済みの担当に限定した操作を渡す。Web と MCP は同じタスクサービスと DB を使う。HTTP はステートレスで JSON 応答を使用する。独立した SSE ストリームは提供しない。OAuth は未対応。

ルートで `bun install --frozen-lockfile` を実行する。`bun run test` は Worker、MCP、DB のテスト、`bun run test:e2e` は Web と 2 種類の MCP 接続の検証、`bun run --cwd mcp test:mutation` は一時コピーを使ったミューテーションテスト。異なる製品で確認する場合は MCP Inspector の stdio 接続と MCPorter の HTTP 接続に別のキーを設定し、上記のレビュー例を試せる。
