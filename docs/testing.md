# テスト方針

[受け入れ条件](requirements.md)ごとに、初期状態、操作、期待する結果を先に決める。境界値はその判定を直接呼べるテストで網羅し、画面では利用者が実際に操作する流れを検証する。不具合の修正では、修正前に失敗するケースを先に追加する。

## どこにテストを置くか

| 確認したいこと | 書く場所と方法 | 例 |
| --- | --- | --- |
| 入力・時刻・状態の判定 | 各パッケージの `node:test`。時刻や入力を固定して表にする | 期限の直前・一致・直後、未指定、上限を1件超えた入力 |
| DB とサービスの整合性 | [app/tests/db](../app/tests/db) で移行済みの一時 DB を使う | 別担当、別ボード、同時更新、一覧・件数・更新結果の一致、失敗後に履歴が増えないこと |
| HTTP・MCP の公開契約 | [app/tests](../app/tests) の Playwright で `request` を使い、ブラウザー不要なら `@api` を付ける | 未認証、別オリジン、権限不足、ページング、再送。ステータスと応答内容を検証する |
| 利用者の操作 | Playwright の `page` で画面を開く | ログイン・同意、直リンク、スマホのタップ、PC のキーボード操作、送信失敗からの復帰 |
| 配布後の動作 | [Worker テスト](../app/tests/worker.mjs)と[インフラのテスト](../infra/tests) | D1・配信資産・レート制限、古いコミットの反映拒否、移行失敗と再試行 |

**シナリオ**は複数の操作を通じて業務の結果まで確認する。例えば、担当 AI が質問したタスクに人が Todo から返信し、AI が MCP で再開する。画面には次のカードが出て、担当と履歴が正しく、同じ返信の再送で履歴が増えないことを確認する。受け入れ条件に応じて API と画面を組み合わせ、一つのシナリオで両方を検証できる。

**ミューテーション**は権限、重複防止、状態遷移、配布条件など、壊れると影響が大きい判定に置く。元のテストが成功することを確認し、一時コピーで条件を一つずつ変えて、狙ったアサーションで失敗することを確認する。構文エラー、環境エラー、置換箇所が見つからない場合は検出に数えない。生き残った変異はテストを補うか、等価である根拠を PR に残す。

## 認証とデータの準備

- メール入力、確認コード、規約同意・改定、パスキー、ログイン後の戻り先が対象なら、[規約のテスト](../app/tests/legal.spec.ts)のように画面から操作する。同意前や未ログインの状態を検証するケースは、その状態から開始する。
- ログイン済みで始めるケースでは [task-client.ts](../app/tests/task-client.ts) の `loginByAPI(page.request, email)` を使い、確認したい URL を直接開く。初期ボードから始めるときは `login(page, email)` を使う。AI の登録も必要なケースは [setup](../app/tests/workflow.ts)（既定は API 認証のみで `/app` を開かず、初期ボードが必要な場合だけ `{ open: true }` を指定）を使い、表示設定の事前反映には [seedDisplay](../app/tests/contrast.ts) を使う。
- ローカルの Better Auth で確認コードを発行し、テストメールの宛先を照合してセッションを作る。最新の文書を取得して未同意のものだけを確認する。認証や権限の判定は有効なままにする。別人の権限は `page.request` と Cookie が独立した `request` で確認する。
- テストごとに架空の利用者を用意する。運営者など同じ利用者が必要な場合もセッションを使い回さない。SQLite とテストメールは Playwright の実行ごとに分ける。同じ実行内では最新メールの保存先を共有するため、1ワーカーで実行する。

## PR の検証範囲

[判定処理](../infra/ci-scope.ts)は PR のマージ結果の第1親が比較元の SHA と一致することを確認し、`git diff --no-renames --name-only -z "$BASE_SHA" HEAD --` で変更ファイルを取得する。改名は削除と追加の両方を調べる。Worker とミューテーションの選択は既存の変更パス・スイート定義を使う。

| `plan` の結果 | 対象 | 実行する検証 |
| --- | --- | --- |
| `docs` | ルートと `app/` の README・AGENTS、`docs/` 直下の説明用 Markdown、PR テンプレートだけ | 資格情報・D1 の検査、差分の判定と `verify`。リンクや説明の正しさはレビューで確認する |
| `pr-fast` | 対応表が有効で、単体・結合・変異テストの変更だけで関連 E2E がない PR | `checks`（Lint・型・単体/結合・ビルド・Playwright `@api`、Worker/サーバー/DB/配信設定変更時はローカル D1 移行＋`build:worker`＋`test:worker` も実行）、差分に紐づくミューテーション、および UI/iOS 関連変更時は `e2e_ios`（Playwright Mobile Safari WebKit）を並列実行 |
| `pr-specs` | 有効な対応表と既存ルールで全変更を判定でき、変更・関連 spec の前回の合計が160件以下の PR | 上記 `checks`・該当する変異・UI/iOS 関連変更時の `e2e_ios` と並行して、`e2e_pr` で選択した `.spec.ts` を1ワーカーで実行 |
| `full` | `main` への push、手動の `preview`・`up`、差分が空または不明、基盤変更、対応表が無効、影響を判定できない変更を含む場合、対象が160件を超える場合 | `checks` 全工程（ローカル D1・Worker・Pulumi プレビュー・配布物作成）、全ミューテーション、Playwright Chromium 8分割全件、`e2e_ios`（Mobile Safari WebKit スイート）、対応表の生成・検証 |

`docs/mockups`、`docs/site`、`docs/admin` は配信物の入力なので説明資料（`docs`）に含めない。依存関係が変わったら[判定のテスト](../infra/tests/ci-scope.test.ts)と対象パスを一緒に見直す。

### ファイルと E2E の対応表

1. 全件実行時だけ [Playwright の計測用 fixture](../app/tests/impact/fixture.ts) を有効にする。画面・API のパスは Next.js のルートファイルに変換する。実行した JS はバンドルの入力全体、CSS は Chromium が使ったルールをソースマップで元の入力に戻す。範囲を取得できなければそのバンドル全体を含める。URL、識別子、通信内容、画面は対応表に保存しない。
2. [集約処理](../infra/build-test-impact.ts)が全分割の SHA、全 spec の過不足と重複、Git 管理対象のパスを確認する。spec と観測したファイルから TypeScript の import、再エクスポート、文字列リテラルの動的 import・require をたどる。例えば料金プランの UI を使う自動学習テストから `app/src/ui/account.tsx` 経由で `plan-panel.tsx` を特定できる。
3. 同じリポジトリの比較元 SHA で成功した `main` の push だけから対応表を取得する。[選択処理](../infra/test-impact.ts)で実測・依存関係・変更した spec（追加を含む）・既存の明示ルールの和集合を取り、選択理由を Actions の Summary に残す。
4. 初回、期限切れ、取得失敗、形式や SHA の不一致、記録漏れでは全件実行する。新規ソース、削除、改名、共通設定、CI・計測基盤、対応先のないソースを含む場合も全件に戻す。新しい spec は前回の件数がないため1件として見積もる。実測には未実行の分岐や動的依存の限界があるため、`main` で毎回全件を再検証する。

すべての PR で[資格情報・D1 の検査](deployment.md#ci-の検証)を行う。`main` への push とブランチからの手動 `preview`・`up` は必ず全件検証する。`verify` は計画と各ジョブの結果を照合する。計画の失敗、未知の計画、失敗・中断・予定外のスキップがあればマージ条件を満たさない。

## iOS Safari・ホーム画面 PWA の多層検証

Playwright の WebKit 実行だけでは OS 固有の挙動（実機ピンチズーム・ソフトキーボード・`standalone` PWA Web Push・実マイク音声認識・Face ID パスキー）を完全に再現できないため、次の 4 層で検証する。

| 層 | 実行手段 | 検証対象 |
| --- | --- | --- |
| 1. Playwright Mobile Safari（WebKit） | `bun run test:e2e:ios`（[`playwright.ios.config.ts`](../app/playwright.ios.config.ts) / [`playwright.ios-suite.ts`](../app/playwright.ios-suite.ts)） | WebKit エンジンでの CSS・レイアウト・縦横表示・入力 `font-size >= 16px`・ズーム抑止・タッチ操作・音声 UI・カレンダー・主要業務フロー。UI/iOS 関連 PR と `main` push で `ci.yml` の `e2e_ios` が自動実行 |
| 2. iOS 固有契約＋ミューテーション | `node --test tests/db/ios-safari-contracts.test.ts tests/db/ios-simulator-smoke.test.ts` および `node tests/planning-mutations.mjs --suite ios-safari-contracts,ios-simulator-smoke,viewport-zoom-lock,voice-tap-interim,gyro-parallax,shake-gesture` | iPhone / iPadOS（`MacIntel` + マルチタッチ）判定、`navigator.standalone` の Push・インストール・更新文言分岐、`visualViewport` ピンチ保護、`webkitAudioContext` 同期起動・24kHz フォールバック、`@property` 継承・`:has` 無効化・非表示入力クリップ・`radio-mode` 累積認識・赤入れフォーカス保持、WebKit スイートの CDP 非混入 |
| 3. Xcode iOS Simulator 実 MobileSafari | `bun run test:ios:simulator`（macOS）/ [`.github/workflows/ios-simulator.yml`](../.github/workflows/ios-simulator.yml)（`macos-15`） | Apple `safaridriver` 経由で iOS Simulator 上の実 MobileSafari を起動し、ログイン・16px 以上入力・横溢れなし・ズーム抑止・ホーム画面追加案内・非 standalone Push 案内・Todo 返信をスモーク検証 |
| 4. 実機 iPhone 確認（リリース前・iOS 変更時） | dev 環境を実機 iPhone Safari / ホーム画面 PWA で手動確認 | 下記チェックリスト（シミュレータやヘッドレス WebKit では再現不能なハードウェア・OS 連携） |

### 実機 iPhone 確認チェックリスト（iOS 関連変更・リリース前）

- [ ] **ズーム抑止と入力操作**: 通常画面のピンチ・近接ダブルタップでページ全体が拡大されず、入力欄フォーカス時も自動ズームしない。ボタン連打・定期カレンダーの 2 本指ピンチ（月 ⇄ 週 ⇄ 日）・画像赤入れエディタの拡大移動は維持される。
- [ ] **ソフトウェアキーボードと Safe Area**: Todo 返信・ハヤテ相談・タスク作成・画像メモでキーボード表示時に操作ボタンや入力欄が隠れず、閉じると元の位置に戻る。ノッチ／Dynamic Island・ホームインジケータと重ならない。
- [ ] **ホーム画面 PWA（`standalone`）と Web Push**: Safari の共有 →「ホーム画面に追加」から起動し、相棒アイコン・起動画面が正しく表示され、非表示になるインストール案内と `standalone` でのプッシュ通知オン・テスト受信・通知タップ遷移を確認する。
- [ ] **音声・オーディオ**: タップ音声入力と Push-to-Talk で発話中の中間結果がリアルタイム反映され、停止時にテキストが欠損しない。ハヤテ Live 音声会話（マイク許可・音声再生）と朝の報告「耳で聴く」が初回タップから無音にならず再生される。
- [ ] **センサー・認証・ジェスチャ**: ジャイロ／シェイクのオプトイン時に iOS 権限ダイアログが表示され、設定どおり動作する。Face ID / Touch ID パスキー登録・再ログインと、画面端スワイプ戻る・オーバースクロールがタブ切替や引いて更新と干渉しない。

## 手元での確認と記録

クリーンな作業ツリーのルートで依存関係をインストールしてから、変更中のケースを絞って再現できる。

```sh
bun install --frozen-lockfile
bun run test
bun run test:e2e --grep @api
bun run test:e2e legal.spec.ts
bun run test:e2e:ios tests/ios-safari.spec.ts
bun run --cwd infra test:mutation
```

全件の手順は[ローカル検証](deployment.md#ローカル検証)を参照。全件実行では `@api` も各ファイルの一部として一度だけ実行する。[開発・マージ規則](../AGENTS.md)に従い、開発変更では単体・結合、E2E、シナリオ、ミューテーションの結果を記録する。CI の対象外でも必要な検証は手元で補い、未確認のままマージしない。

高速化の評価では同じケース・ワーカー数で変更前後を比較する。CI では最初のジョブ開始から `verify` 完了までの待ち時間と、各ジョブの実行時間の合計を分けて記録する。失敗や再試行、実行件数の変化も併記する。
