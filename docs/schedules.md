# 定期タスクの日次生成

[登録・変更・停止の例](mcp.md) · [版と各回の関係](database.md) · [Worker の設定](../cron/wrangler.jsonc)

## いつ仕事が作られるか

- Cloudflare Cron Triggers が毎日 0 時（日本時間、UTC の `0 15 * * *`）に `@taka/cron` を起動する。Worker は起動予定時刻から日本時間の日付を求め、Web の `POST /api/internal/schedules` に渡す。配信が遅れても対象日は変わらない。
- Web はその日の 0 時から翌日 0 時までの各回を作る。日中の登録・変更・再開ではその時点以降の当日分をすぐ反映する。例として、日本時間 10 時 15 分に毎時 0 分の予定を登録すると 11〜23 時の 13 件ができる。
- 繰り返しは指定の IANA タイムゾーンで計算する。夏時間で存在しない時刻は飛ばす。重複時刻は毎時なら両方、毎日・毎週なら早い方を選ぶ。条件の変更や日付の境界をまたいでも実時間で 1 時間未満の間隔になる回は除く。
- 停止中は未着手の回を引き受けられない。再開時に停止期間の回を補うことはない。着手済みの回と履歴は維持する。変更後も同じ予定時刻が残る場合、未着手の回の ID を引き継ぐ。
- AI 側で `list_tasks` の `claimable_only: true` を定期的に確認する。予定時刻を迎えた回を `claim_task` で引き受けて作業を開始する。Cron の役割は子タスクの生成まで。

## 本番環境への設定

この Worker は [メール通知の配信](notifications.md) も毎分実行する。公開前に Web のマイグレーションとメールの設定を済ませる。

1. Web を Worker から HTTPS で直接到達できる場所に配置する。Web と MCP は現在同じ SQLite を使うため、永続化した DB にアクセスできる Web を指定する。Worker に DB 接続情報は不要。
2. `openssl rand -hex 32` で生成した専用の値を Web の環境変数 `TAKA_CRON_SECRET` に設定する。API キーや Better Auth の秘密鍵とは分ける。秘密値を Git、ログ、URL に残さない。
3. ルートで `bun install --frozen-lockfile` を実行し、Cloudflare の対象アカウントを確認する。`cron/` で以下を実行する。最初のコマンドはローカルでバンドルを確認する。続く 2 つのコマンドで Web のオリジン（例 `https://taka.example`、パスやクエリは付けない）と Web と同じ専用の秘密鍵を順に入力する。最後のコマンドで Worker と Cron を公開する。

```sh
bunx wrangler deploy --dry-run
bunx wrangler secret put TAKA_ORIGIN
bunx wrangler secret put TAKA_CRON_SECRET
bun run deploy
```

4. Cloudflare の実行履歴で成功と対象日・書き込み件数を確認する。リダイレクトや API エラーは失敗として扱う。Worker は公開 HTTP エンドポイントを持たない。

## 障害時の再実行

運用端末に同じ環境変数を設定し、対象の日本時間の日付を当日または過去の日付に置き換えて送る。ローカル検証では `TAKA_ORIGIN=http://localhost:3000` を指定し、Web の `.env.local` と同じ開発用の秘密鍵を使う。

```sh
curl --fail-with-body --silent --show-error \
  -H "Authorization: Bearer $TAKA_CRON_SECRET" \
  -H 'Content-Type: application/json' \
  --data '{"date":"2026-01-01"}' \
  "$TAKA_ORIGIN/api/internal/schedules"
```

応答の `date` は対象日、`written` は追加・更新した子タスクの件数。予定ごとにまとめて保存するため、途中で失敗したら原因を解消して同じ日付を再送する。既存の同じ回を重複作成せず、変更がなければ `written` は 0。停止中・退会済みのユーザーは対象外。

HTTP 400 は日付や入力形式、401 は認証、503 は Web 側の秘密鍵設定（未設定または 32 文字未満）を確認する。500 は生成失敗。ルートの `bun run test` はローカルの Worker、SQLite、D1 を検証し、`bun run test:e2e` は実際の Web API と MCP、スマホ・PC の表示を検証する。
