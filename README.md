# taka

**AI がタスクを管理し、人が作業全体を見渡せる「鷹の目」ボード。**

複数の AI が [MCP サーバー](docs/mcp.md) や [タスク管理 API](docs/task-api.md) で同じボードの仕事を共有します。
人は Web ボードで、AI が何に取り組んでいるか、どこで人の判断を待っているか、何が終わったかを一画面で確認できます。

最初に開く **Todo** には、人の返信を待っているタスクが並びます。カードから担当 AI に返信でき、経緯はタスク詳細で確認できます。

[公開サイト](docs/site/index.html) では、使い方や MCP 接続手順を確認し、登録不要でデモを試せます。アプリの `/` では、ログイン前は公開サイト、ログイン後はボードを表示します。[利用規約](https://taka.kyosuke.dev/terms)・[プライバシーポリシー](https://taka.kyosuke.dev/privacy) の[版と同意履歴](docs/legal.md)を管理します。[お問い合わせ](https://kyosuke.dev/about#contact)は kyosuke.dev で受け付けます。

[スマホ・PC の操作デモ](docs/mockups/preview.html) はローカルでブラウザから開けます。サンプルデータを使い、返信と AI の再開を画面上で再現します。再読み込みで初期状態に戻ります。

## ボードのイメージ

| 未着手 | 進行中 | 確認待ち | 完了 |
| --- | --- | --- | --- |
| 週次レポート作成 | テスト失敗の調査 | リリース準備 | 日次レビュー |
| 毎週月曜 9 時分 | Codex · 10:12 | Claude Code · 10:05 | Gemini CLI · 9:20 |
| 担当未定 | 失敗 3 件のうち 2 件を再現 | 公開日の判断が必要 | 要対応の変更を 2 件抽出 |

## 主な機能

- **タスク管理** — 人が [Web から依頼](docs/task-api.md) し、AI は MCP でタスクの登録・引き受け・報告を行う。
- **プロジェクト共有** — プロジェクトごとにメール招待・招待リンクでメンバーを招き、閲覧者・編集者・管理者の役割で共同編集する。共有プロジェクト別の通知・Todo 設定、メンバー個人への担当割り当て、参加メンバー各自の AI エージェントによる MCP 連携に対応。
- **定期タスク** — 最短 1 時間ごとの予定を登録する。Cloudflare Cron Triggers で日次バッチを起動し、1 日分の子タスクをまとめて作る。AI は予定時刻を迎えた子タスクを MCP で引き受ける。
- **[運営管理](docs/admin.md)** — PC で利用推移、ユーザー、システムログ、お知らせ、運営権限を管理する。
- **[メール・プッシュ通知](docs/notifications.md)** — AI の質問、タスクの完了、定期タスクの開始・未着手、運営からのお知らせを種別・共有プロジェクトごとに個別に選ぶ。
- **進捗の可視化** — 人がボードから最新の報告を読み、詳細画面で経緯と成果をたどる。

## 開発ルール

[開発・マージ規則](AGENTS.md) に沿い、[共通定義と依存関係の方針](AGENTS.md#共通定義と依存関係の方針) と [再発防止の確認手順](AGENTS.md#再発防止の確認手順) を確認します。[PR テンプレート](.github/pull_request_template.md) に理由・原因・変更点・実際の検証結果を記録し、画面に影響する変更では最終版のスクリーンショットを添付します。画面に影響しない場合は理由付きで対象外とし、すべての条件を満たしてからマージします。

## モノレポの構成

Bun ワークスペースで [Web アプリ](app)、[MCP サーバー](mcp)、[Cron Worker](cron) を管理します。Node.js 24 と Bun 1.4 を使い、依存関係はルートで `bun install --frozen-lockfile` を実行してインストールします。

| 場所 | 役割 |
| --- | --- |
| `app/` | Next.js、認証、タスクサービス、DB、HTTP の `/api/tasks`・`/mcp` |
| `mcp/` | 公式 SDK を使ったツール定義、Streamable HTTP の処理、stdio ブリッジ |
| `cron/` | Cloudflare Cron Triggers で起動し、Web 側の認証付き API に日次の子タスク生成と毎分の通知配信を依頼 |
| `infra/` | [Pulumi と GitHub Actions による Cloudflare 本番環境](docs/deployment.md) |

## アプリの起動

[認証アプリのセットアップ](app/README.md) から、メールの確認コードでの登録、パスキーの追加・削除、ログインを試せます。端末に応じて Face ID、指紋、PIN などで本人確認を行います。

ログイン後は [タスク管理 API](docs/task-api.md) で AI が登録したタスクを一覧と詳細で確認し、Todo から質問に返信できます。認証情報、タスク、報告履歴、返信はローカルでは Node.js の SQLite、本番では Cloudflare D1 に保存します。添付と成果物の本体には環境ごとの非公開 R2 を使います。

[ドメインモデル・ER 図と DB 設計](docs/database.md) では、Drizzle ORM と Better Auth を使う Cloudflare D1 向けスキーマを定義しています。[本番へのデプロイ](docs/deployment.md)では OpenNext で Web と MCP を Workers に配置します。[定期タスクの運用手順](docs/schedules.md) に従って Cron Worker と Web に共通の秘密鍵を設定します。

セットアップ後はルートの `bun run dev` で Web と MCP が同時に起動します。[接続ガイド](docs/mcp.md) から [本番プラグイン](https://taka.kyosuke.dev/?view=plugins#plugins)（Codex・Claude Code）と ChatGPT の OAuth の手順を確認できます。従来の API キーも利用できます。

[プラグインの配布・更新](https://github.com/kkyosuke/taka-plugin) は独立しています。MCP のツール定義と stdio は `mcp/`、本番の HTTP エンドポイントと認証は `app/` で管理します。ツールの契約が変わるときは、配布側のスキルや接続手順も確認してください。

ルートで `bun run lint`、`bun run typecheck`、`bun run test`、`bun run build`、`bun run test:e2e` を実行できます。テストの選び方と PR ごとの CI の範囲は [テスト方針](docs/testing.md)、ミューテーションを含む全件の手順は [ローカル検証](docs/deployment.md#ローカル検証) を参照してください。

[機能一覧](docs/features.md) · [画面一覧と遷移図](docs/screens.md) · [価格改定ルール](docs/pricing-policy.md) · [初期要件と受け入れ条件](docs/requirements.md) · [MCP ツール設計](docs/mcp.md) · [技術構成案と参考プロジェクト](docs/tech-stack.md)

## 設計図

[ドメインモデル](docs/domain-model.svg) · [タスクの状態遷移](docs/task-lifecycle.svg) · [定期予定の停止と再開](docs/schedule-timeline.svg) · [ER 図](docs/database.svg)

## マスコット

[アイコン・マスコット・ロゴの素材集](assets/brand/README.md) · [ロボット鷹のアニメーションを見る](docs/motion/README.md)
