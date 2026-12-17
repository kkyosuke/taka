# 技術スタックの比較と選定理由

[README に戻る](../README.md)

## taka の初期構成案

人は Web ボードを開き、AI は MCP 経由でタスクを操作する。両者が同じデータを参照できるように、ezumo の Web 構成を第一候補とする。

- **Web ボード** — Next.js でタスクの一覧と詳細を表示する。MCP サーバーと同じタスクと履歴を読み出す。
- **保存** — [Drizzle ORM で Cloudflare D1 用スキーマを定義](database.md)。タスクと繰り返し予定を分け、履歴からタスクの状態と担当を求める。
- **定期実行** — Cloudflare Cron Triggers で Worker の `scheduled()` を日次生成と毎分の [通知配信](notifications.md) に分けて起動する。[日次生成](schedules.md) は日本時間 0 時に動かす。Cron 式を `0 15 * * *`（UTC）とし、[当日分の子タスク](requirements.md)を一括生成する。D1 では `(schedule_id, scheduled_at)` に一意制約を設ける。
- **AI 連携** — taka が [MCP サーバー](mcp.md) を提供する。各クライアントで共通のツールと権限判定を使う。Bun ワークスペースの `@taka/mcp` に公式 TypeScript SDK で実装し、Streamable HTTP と stdio ブリッジに対応する。

人の閲覧・返信権限と AI の更新権限を分ける。人のログインには [Better Auth とパスキー](../app/README.md) を導入し、ローカルでは Node.js の SQLite、[本番の OpenNext Worker](deployment.md) では D1 に認証データを保存する。AI はエージェントごとの Bearer キーで同じ所有者のボードに接続する。画面は約 15 秒間隔で更新する。

## 将来、人向けの CLI を追加する場合

単発のコマンドで作業が完結するなら、[tora の Cargo.toml](https://github.com/KKyosuke/tora/blob/c3ab469ce88a40f9dff043069198f1fd20dfda20/Cargo.toml) を出発点にする。
[tora の CI](https://github.com/KKyosuke/tora/blob/c3ab469ce88a40f9dff043069198f1fd20dfda20/.github/workflows/ci.yml) に合わせ、最初は stable を使う。

| 項目 | 初期案 |
| --- | --- |
| 言語・ビルド | Rust 2024、Cargo、単一パッケージ |
| 引数解析 | clap 4.5 の derive 機能 |
| 品質チェック | rustfmt、Clippy、Cargo のテスト |
| 最初の結合テスト | 正常な入力での標準出力と、不正な入力での標準エラー出力・終了コードを確認する |

複数の処理を一覧しながら操作する必要が出たら、[usagi の構成](https://github.com/KKyosuke/usagi/blob/6a8a761cd865e21dbde726ac1b48e1027047e5e4/Cargo.toml) を参考にする。
usagi は CLI、TUI、デーモン、共通処理を Cargo ワークスペース内の別クレートに分けている。
[日付固定の nightly](https://github.com/KKyosuke/usagi/blob/6a8a761cd865e21dbde726ac1b48e1027047e5e4/rust-toolchain.toml) も使っているため、ツールチェーンは必要な機能に応じて選ぶ。

## Web ボードの参考構成

スマートフォンや PC のブラウザから操作するなら、[ezumo のアプリ構成](https://github.com/KKyosuke/ezumo/blob/140d28ad933bc0af3541d2e8bee66c93c8d7d0c3/app/package.json) を出発点にする。

| 項目 | 初期案 |
| --- | --- |
| 言語・パッケージ管理 | TypeScript（strict）、Bun |
| 画面 | Next.js 16（App Router）、React 19、CSS Modules |
| 品質チェック | Oxlint、TypeScript の型チェック、Bun による単体テスト |
| 最初の E2E テスト | Playwright で、画面からの入力が期待する結果として表示されることを確認する |

[ezumo の README](https://github.com/KKyosuke/ezumo/blob/140d28ad933bc0af3541d2e8bee66c93c8d7d0c3/README.md) では、データ保存に Drizzle ORM と Cloudflare D1、認証に Better Auth を使っている。
taka も同じ構成に合わせ、パスキーとレート制限用のテーブルを加えた。既存の認証 DB からの移行は [D1 への切り替え手順](database.md#d1-に切り替える際の手順) を参照。
