# 鷹の認証アプリ

Next.js 16、React 19、Better Auth でパスワードレス認証を行う。パスキーの公開鍵、アカウント、セッションは Node.js の SQLite に保存する。ログイン後は [タスク管理 API](../docs/task-api.md) と同じ DB のタスクを表示し、Todo と詳細からの返信を保存する。既存環境も起動前に `bun run db:migrate` を実行する。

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
- `BETTER_AUTH_SECRET` は32バイト以上の乱数から作成し、安全に管理する。`TAKA_LOCAL_MAIL=0` にして、Resend の `RESEND_API_KEY` と送信元 `TAKA_EMAIL_FROM` を設定する。ローカルメールは localhost 以外と本番実行時に拒否する。
- Node.js の永続ディスクに `TAKA_DATA_DIR`（既定は `.data`）を用意し、公開ディレクトリの外に置く。デプロイ時に環境変数を設定して `bun run db:migrate`、`bun run build`、`bun run start` を実行する。ビルド時に生成する `.generated` と `public` も必要になる。Cloudflare D1 への移行は別途行う。

## 確認

```sh
bun run lint
bun run typecheck
bun run build
bunx playwright install chromium
bun run test:e2e
```

既存の Chromium を使う場合は `CHROMIUM_PATH` に実行ファイルのパスを指定する。テストは専用 DB と localhost の仮想認証器を使い、外部にメールを配信しない。

## 通知設定

右上のアイコンから「通知設定」でメールの種類を選ぶ。[配信の設定・ローカルでの確認手順](../docs/notifications.md) を参照。既存環境でも `bun run db:migrate` で配信テーブルとトリガーを追加する。

## 運営管理画面の PC デモ

`/admin` はログイン済みでメール確認済みの運営者だけが開ける。既定では誰にも許可していない。ローカル開発で試すには、`.env.local` の `TAKA_ADMIN_EMAILS` に確認済みのメールアドレスをカンマ区切りで設定し、開発サーバーを再起動する。ログインしてから `/admin` にアクセスする。

画面上の運営者や権限はサンプルで、許可リストとは独立している。利用停止・お知らせの公開・権限変更は実際のアカウントや外部サービスに反映されない。デモの監査ログを含め、すべての変更を再読み込みでリセットする。認証なしで画面を試す場合は [静的デモ](../docs/admin/index.html) を開く。

## D1 用データベース設計の検証

[ドメインモデル・ER 図と移行計画](../docs/database.md) に対応する定義は `src/server/db/schema/`、SQL は `drizzle/` にある。
`bun run test:db` は一時的な Miniflare D1 でマイグレーション、Better Auth のメール確認、業務制約とクエリを検証する。
スキーマを変更したら `bun run db:generate --name 変更名` を実行する。独自トリガーの変更は `--custom` で別途作成する。
現行の `bun run db:migrate` は Node.js 用 SQLite に認証・業務テーブルを作成するコマンドで、D1 には適用しない。
