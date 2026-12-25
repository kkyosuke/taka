# 鷹の認証アプリ

Next.js 16、React 19、Better Auth でパスワードレス認証を行う。パスキーの公開鍵、アカウント、セッションはローカル開発では Node.js の SQLite、本番では D1 に保存する。ログイン後は [タスク管理 API](../docs/task-api.md) と同じ DB のタスクを表示し、Todo と詳細からの返信を保存する。ローカルの既存環境も起動前に `bun run db:migrate` を実行する。

## ローカル起動

Node.js 24 と Bun 1.4 を使う。リポジトリのルートで、初回のみ次のコマンドで設定を作る。すでに設定済みの場合は秘密鍵を維持する。

```sh
bun install --frozen-lockfile
cd app
umask 077
test -f .env.local || sed "s/^BETTER_AUTH_SECRET=$/BETTER_AUTH_SECRET=$(openssl rand -hex 32)/" .env.example > .env.local
bun run db:migrate
bun run dev --hostname 127.0.0.1
```

1. [localhost:3000](http://localhost:3000) で「ログイン」から「新規登録はこちら」を開き、名前とメールアドレスを入力する。
2. ローカル開発用の `TAKA_LOCAL_MAIL=1` ではメールを配信せず、`app/.data/last-email.txt` に直近の宛先と確認コードを保存する。5分以内に6桁のコードを入力する。OTP は DB にハッシュとして保存し、誤入力は3回まで受け付ける。
3. 「パスキーを登録」で端末の本人確認を行う。パスキーを登録せずに「Todo を開く」も選べる。
4. ログアウトし、「パスキーでログイン」から Todo に戻る。別端末での再登録や復旧には同じメールアドレスで確認コードを受け取る。

[MCP の接続ガイド](../docs/mcp.md) に従って、ログイン後に AI を追加する。Web サーバーの `/mcp` に Streamable HTTP で接続できる。

## 認証の仕組み

- ログインと新規登録は同じメール確認処理を使う。確認できた未登録のアドレスにはアカウントを作成する。メールでの認証後は設定画面、パスキーでの認証後は Todo を開く。
- パスキーは WebAuthn の検出可能な資格情報を利用し、登録と認証の両方で本人確認を必須にする。Face ID、指紋、PIN などの手段は OS と認証器が選択する。鷹は秘密鍵や生体情報を受け取らない。
- パスキー追加には直近の認証が必要。設定での削除は鷹の公開鍵登録を解除する。端末のパスワードマネージャーに残った登録は端末側で管理する。
- メールでの再ログインを許可するため、メールアカウントの保護も重要。アプリのパスキーによる認証はメールに追加する二段階認証ではない。

## HTTPS 環境

- `BETTER_AUTH_URL` にユーザーが開く固定の HTTPS オリジンを指定する。ホスト名が RP ID になり、登録したパスキーは他のドメインには引き継がれない。スマホの実機確認には、端末から到達できる HTTPS ドメインを使う。
- `BETTER_AUTH_SECRET` は32バイト以上の乱数から作成し、安全に管理する。本番では Cloudflare Email Sending を有効にし、Web Worker の `EMAIL` バインディングと `TAKA_EMAIL_FROM` で確認コード・通知を送る。ローカルメールは localhost 以外と本番実行時に拒否する。
- [本番は Cloudflare Workers、D1 と R2](../docs/deployment.md) を使用する。`build:worker` で本番用 DB アダプターを選択し、D1 と R2 のバインディングはリクエスト内で取得する。ローカルのファイル本体は `TAKA_DATA_DIR`（既定 `.data`）配下の `attachments/` に保存する。開発機では Cron が自動実行されないため、移行と回収はローカルの `POST /api/internal/attachments` に専用の Cron 認証でリクエストする。

## 確認

```sh
bun run lint
bun run typecheck
bun run build
bunx playwright install chromium
bun run test:e2e
```

既存の Chromium を使う場合は `CHROMIUM_PATH` に実行ファイルのパスを指定する。テストは専用 DB と localhost の仮想認証器を使い、外部にメールを配信しない。

## タスク計画と稼働状況

既存のローカル環境は `bun run db:migrate` で 0010（質問ごとの返信候補）まで適用する。[計画と進捗の仕様](../docs/task-api.md#計画と進捗)と [MCP 操作例](../docs/mcp.md#子タスクの登録と進捗確認)を参照。

- `node --test tests/db/planning.test.ts` で依存関係、深い階層、競合、停滞判定と再実行を検証する。
- `bun run test:e2e planning.spec.ts` でスマホからの依頼、AI の着手、PC での中止・再実行と停滞の解消を確認する。
- `node tests/planning-mutations.mjs` は `tests/mutations/*.mjs` を自動検出し、一時コピーでサービス、DB トリガー、通知、UI 契約の判定を一つずつ変更して検証する。新しいミューテーションケースは `tests/mutations/<suite>.mjs` として独立ファイルで追加する（局所実行は `node tests/planning-mutations.mjs --suite <suite>`）。MCP は `bun run --cwd ../mcp test:mutation` で検証する。

## 通知設定

右上のアイコンから「通知設定」でメールの種類を選ぶ。[配信の設定・ローカルでの確認手順](../docs/notifications.md) を参照。既存環境でも `bun run db:migrate` で配信テーブルとトリガーを追加する。

## 運営管理画面（PC）

`bun run db:migrate` の実行後、`.env.local` の `TAKA_ADMIN_EMAILS` に初期管理者のメールアドレスを設定する。サーバーを再起動し、メール確認済みの対象アカウントでログインして `/admin` を開く。初回の 1 人を登録した後は「運営者管理」から権限を設定する。

利用停止・公開・権限変更は DB に保存される。公開時は通知メールも予約する。[導入・権限・管理 API](../docs/admin.md) を確認する。サンプルデータで操作する場合は [静的デモ](../docs/admin/index.html) を使う。

## D1 用データベース設計の検証

[ドメインモデル・ER 図と移行計画](../docs/database.md) に対応する定義は `src/server/db/schema/`、SQL は `drizzle/` にある。
`bun run test:db` は一時的な Miniflare D1 でマイグレーション、Better Auth のメール確認、業務制約とクエリを検証する。
スキーマを変更したら `bun run db:generate --name 変更名` を実行する。独自トリガーの変更は `--custom` で別途作成する。
現行の `bun run db:migrate` は Node.js 用 SQLite に認証・業務テーブルを作成するコマンドで、D1 には適用しない。
