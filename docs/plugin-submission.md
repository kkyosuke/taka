# TAKA の Codex プラグインと ChatGPT 接続の公開準備

[本番サイト](https://taka.kyosuke.dev/#plugins) で接続手順を案内する。Codex では [GitHub のマーケットプレイス](https://github.com/kkyosuke/taka-plugin/blob/main/.agents/plugins/marketplace.json) からインストールできる。ChatGPT では [MCP 接続](mcp.md#chatgpt) を個別に登録する。いずれも公開ディレクトリへの掲載は未申請。

## Web での動作確認と公開

- ChatGPT Web では開発者モードとカスタムアプリ作成が利用できるアカウントで [本番 MCP を登録](mcp.md#chatgpt) する。ワークスペースで書き込みが許可されていることを確認し、専用のテストデータを使って下のシナリオを試す。
- Codex CLI の GitHub インストールは端末ごとの設定。Codex Web は利用するワークスペースで TAKA が選択できること、OAuth で接続できることを別途確認する。公開アプリを参照する構成では、[OpenAI の例](https://github.com/openai/plugins/blob/main/plugins/notion/.app.json) のように発行されたアプリ ID を使用する。TAKA の ID は未設定。MCP の二重登録を避ける。
- 一般公開の際は対象製品と配布先を申請画面で確認し、承認後にそれぞれの Web 画面から再検証する。

## 掲載用の原稿

- 名称は **TAKA**。接続先は `https://taka.kyosuke.dev/mcp`。
- 紹介文は「AI のタスク、進捗、質問をひとつのボードで共有」。
- TAKA は Codex と人が仕事を受け渡すためのタスク管理ツール。Codex が担当できるタスクを探し、作業中の報告と質問をボードに残す。人はスマホの Todo から返信できる。Codex は最新の回答を読んで作業を再開する。
- カテゴリは Productivity。提供者候補はリポジトリ所有者の `kkyosuke`。公開者の登録名との一致は申請前に確認する。
- [パッケージ](https://github.com/kkyosuke/taka-plugin/tree/main/plugins/taka) の [表示情報・開始プロンプト](https://github.com/kkyosuke/taka-plugin/blob/main/plugins/taka/.codex-plugin/plugin.json)、[アイコン](https://github.com/kkyosuke/taka-plugin/blob/main/plugins/taka/assets/icon.png)、架空データの画面例を使用する。

| タスク一覧 | 人が質問に答える Todo |
| --- | --- |
| ![一覧](https://raw.githubusercontent.com/kkyosuke/taka-plugin/main/plugins/taka/assets/tasks.png) | ![Todo](https://raw.githubusercontent.com/kkyosuke/taka-plugin/main/plugins/taka/assets/todo.png) |

## デモ動画

本番反映後、申請の **Demo recording URL** に [https://taka.kyosuke.dev/demo](https://taka.kyosuke.dev/demo) を入力する。ログアウトした状態でページを開き、再生とシークを確認する。[MP4](https://taka.kyosuke.dev/demo.mp4) も直接開ける。

架空のタスクを使い、質問への返信と作業の再開を TAKA 側で実演した約 20 秒の無音動画。Codex での操作や OAuth の接続手順は映っていない。収録を更新する場合は `app/public/recordings/demo.mp4` と同じ内容で同じ場所の `demo.webm` と冒頭の `app/public/demo.webp` を作り直し、英語の説明も確認する。

## 審査時の操作例

登録制限のある dev を審査先にしない。[管理画面から審査用の一般ユーザーを作成](admin.md#審査用の一般ユーザーを作成する)し、専用ボードに架空の未着手タスクを一つ用意する。手順中の認証情報や認可 URL は公開リポジトリに書かない。

1. [接続手順](mcp.md) に沿って OAuth を開始し、一度キャンセルする。アクセスが許可されないことを確認する。再試行し、新規 AI エージェントで許可する。
2. 「今引き受けられるタスクを一覧にして」と依頼する。一覧だけが返り、タスクは未着手のまま。
3. 「このタスクを引き受け、希望の提出形式を質問して」と依頼する。Todo に質問が届く。人が「Markdown で」と返信する。
4. 「回答を確認し、Markdown で結果を報告して」と依頼する。経緯と結果が同じ詳細画面に残る。
5. AI エージェント管理で OAuth を解除する。以後の呼び出しが再認証を求めることを確認する。

## データ・権限の説明案

利用者が選んだ AI エージェントに、自分のボード全体および参加中の共有プロジェクト（プロジェクトの役割 `viewer` / `editor` / `admin` に応じた範囲）のアクセスを許可する。接続先にはプロジェクト、タスク本文、履歴、質問、返信、成果物 URL、定期予定などの取得結果が渡る。変更系ツールはタスク作成・更新、引き受け、進捗・質問・完了の記録、定期予定の作成・更新に対応する（共有プロジェクトでは `viewer` は閲覧専用、指示・プロジェクト編集は `admin` 役割と AI 個別許可の両方が必要）。人としての返信、運営管理、アカウント変更、共有メンバー管理には使えない。認証情報をチャットに入力する必要はない。OAuth の解除と API キーの失効は別々に行う。共通スキル・マニフェストは `kkyosuke/taka-plugin` v1.0.6 以降で共有プロジェクト対応を反映している。

## 公開前の確認事項

- [x] 公開先を `taka.kyosuke.dev` に決定し、`.mcp.json`、表示情報、スキルと手順書を切り替える。
- [x] [サポート窓口](https://kyosuke.dev/about#contact)を決定。
- [ ] 本番反映後に [利用規約](https://taka.kyosuke.dev/terms) と [プライバシーポリシー](https://taka.kyosuke.dev/privacy) を未ログインで開き、取得データ、保存期間、削除手順、第三者提供と問い合わせ方法が実際の運用と一致することを確認する。
- [ ] 配布ライセンスと公開者情報を確認し、確定した情報だけをマニフェストに反映する。
- [ ] 公開先で Codex と ChatGPT をそれぞれ接続し、上のシナリオを実行する。審査用アクセス方法と必要なテストデータを用意する。
- [ ] [OpenAI の申請案内](https://developers.openai.com/plugins/deploy/submission) と [ガイドライン](https://developers.openai.com/plugins/plugin-guidelines) で、対象製品、提出方法、最新の必須項目を確認する。公開者の承認後に申請する。

形式の参考は OpenAI の [マニフェスト仕様例](https://github.com/openai/skills/blob/49f948faa9258a0c61caceaf225e179651397431/skills/.system/plugin-creator/references/plugin-json-spec.md) と [公開プラグインの実例](https://github.com/openai/plugins)。上記は TAKA 側の準備リストであり、申請先の必須条件を網羅するものではない。
