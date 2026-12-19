# Cloudflare 開発・本番環境

[構成定義](../infra/index.ts) · [GitHub Actions](../.github/workflows/ci.yml) · [反映手順の実装](../infra/release.sh)

```mermaid
flowchart LR
  Human[ブラウザ] --> Domain[独自ドメイン]
  AI[MCP クライアント] -->|POST /mcp| Domain
  Domain --> Web[taka-web / OpenNext]
  Web --> Assets[Workers Static Assets]
  Web --> DB[(D1 / taka-prd)]
  Web -->|ATTACHMENTS| Files[(非公開 R2 / taka-attachments-prd)]
  Pulumi --> Files
  Web -->|EMAIL| Mail[Cloudflare Email Sending]
  Cron[Cron Triggers] --> Schedule[taka-schedules]
  Schedule -->|Service Binding WEB + 専用鍵| Web
  Actions[GitHub Actions / prd] --> Pulumi[Pulumi / taka / prd]
  Pulumi --> R2[(非公開 R2 / state)]
  Pulumi --> Web
  Pulumi --> Schedule
  Pulumi --> DB
  Actions -->|Wrangler SQL| DB
```

本番用のアプリは Next.js を OpenNext でビルドする。Web、MCP、管理画面、Better Auth がリクエスト単位で同じ D1 に接続する。公開先は HTTPS の独自ドメインのみ。両 Worker の workers.dev とプレビュー URL は無効にする。Cron には DB、メール送信バインディング、外部公開用のルートを持たせない。日次生成は日本時間 0 時、メール配信は毎分、添付の移行と回収は5分ごと。

## 環境の選択

dev と prd の各デプロイ用トークンにアカウントの **AI Gateway Edit** を追加する。Pulumi は環境ごとに別の認証付き Gateway を作成し、GitHub Actions Secret の `GEMINI_API_KEY` がある場合だけ対象の Web Worker に AI バインディングと鍵を設定する。リポジトリの Secret を共用でき、同名の環境 Secret が優先される。反映後に接続だけを確認する場合は [疎通確認手順](intake-runner.md#gemini-の疎通を確認する) に沿って対象環境と `action=gateway-check` を手動で選択する。dev・prd とも main 限定。疎通確認では以下のデプロイ処理は実行されない。

| GitHub Environment・Pulumi スタック | Web | Cron | D1 | 手動実行の対象 |
| --- | --- | --- | --- | --- |
| `dev` | `taka-web-dev` | `taka-schedules-dev` | `taka-dev` | main |
| `prd` | `taka-web` | `taka-schedules` | `taka-prd` | `main` のみ |

図の名前は本番用。ホスト名と各種秘密鍵は環境ごとに別の値を使う。PR では秘密情報を使わず、ローカルで両スタックをプレビューする。main の検証が成功すると dev に自動反映する。申請準備期間は dev の HTTPS 検査に成功した同じコミットを prd にも自動反映する。

Pulumi の `cloudflare.getZones` がアカウント ID とホスト名から Zone ID を取得する。例えば `taka.dev.example.org` はホスト名全体、`dev.example.org`、`example.org` の順に完全一致を検索する。対象アカウントの有効なゾーン 1 件を確認できない場合は停止する。ゾーンの手入力は不要。該当なし・403 の場合は対象ゾーンの `Zone Read` とトークンのリソース範囲を確認する。複数階層のサブドメインは、対象ホストをカバーするエッジ証明書も確認する。

## 添付と成果物の R2 移行

1. マージ前に dev と prd の各 GitHub Environment の `CLOUDFLARE_API_TOKEN` が、対象アカウントの **Workers R2 Storage → Edit** を持つことを確認する。既存トークンを差し替える場合は D1 や Workers の既存権限も維持する。Pulumi の state 専用キーの権限拡張や、Web 用のアクセスキーの追加は不要。自動本番反映を保留する場合はマージ前にリポジトリ変数 `TAKA_AUTO_DEPLOY_PRD=false` を確認する。
2. Pulumi が非公開の `taka-attachments-dev` と `taka-attachments-prd` を環境ごとに作成し、各 Web Worker に `ATTACHMENTS` として接続する。既存の同名バケットがある場合は所有者と中身を確認してから取込方針を決める。公開 URL、独自ドメイン、自動削除ルールは設定しない。state バケットとの名前の重複は設定検査で拒否する。
3. 事前に D1 の復旧可能時点と空き容量を確認する。0022 は既存の添付テーブルを複製して制約を変更する。新しい Web Worker の反映後は新規ファイルを R2 に保存する。旧データの読み出しは移行中も可能。
4. Cron が5分ごとにサービスバインディング経由で認証付きの `POST /api/internal/attachments` を実行する。1回で最大4件を移行し、最大6件を回収する。サイズ・SHA-256 が一致したデータだけを切り替える。処理中の中断と一時エラーは15分後から再試行する。保存処理が途切れたオブジェクトは24時間後から回収対象になる。
5. Cron ログの `Attachment maintenance` で `migrated`、`removed`、`failed`、`remaining` を確認する。作業のない回は出力しない。移行完了は該当環境の D1 で次の最初の件数が0になったことと、既存のWeb添付とMCP成果物を開けることで確認する。

```sql
SELECT count(*) AS remaining FROM task_attachment WHERE object_key IS NULL;
SELECT staged, count(*) AS pending FROM attachment_cleanup GROUP BY staged;
PRAGMA foreign_key_check;
```

継続して失敗する場合は Web の R2 バインディング、対象環境、Cron の接続と認証、D1 と R2 のエラーを確認する。移行を一時停止する場合は添付用の5分間隔のトリガーだけを止める。**R2 への保存開始後は、0021 以前の Worker は R2 のファイルを読めない。** 復旧は R2 対応版で行い、D1 を過去の時点に戻す際は回収処理を止めて R2 側と照合する。D1 の復元では削除済みの R2 オブジェクトは戻らない。

## 開発環境の新規登録

Pulumi が Web Worker の `TAKA_SIGNUP_POLICY` を設定する。`dev` では `infra/config.ts` に登録した 1 件の SHA-256 ハッシュと、小文字化したメールアドレスのハッシュを照合する。別名（`+` 付きなど）は許可しない。許可先の更新時は平文をコミットせず、前後の空白や改行を除いた小文字のアドレスからハッシュを再計算する。ハッシュは候補の照合ができるため、本人確認には引き続きメール認証を使う。

登録制限は確認コードの発行前とユーザー作成直前に適用する。設定の欠落時は新規登録を拒否する。既存アカウントのログインは維持し、運営者権限とは独立して判定する。`prd` とローカルは `open`。許可した IP での登録拒否と OTP はデプロイ前の Worker テストで確認する。

## dev の IP 制限

GitHub の dev Environment の Secret `WHITELIST_IPS` に許可する IP アドレスをカンマ区切りで設定する。IPv4・IPv6 の完全一致を使い、ワイルドカード・CIDR・空欄は受け付けない。未設定や不正な設定では反映を止める。更新後は dev に再反映する。値はリポジトリやログに書かず、Pulumi の secret として dev Worker にだけ渡す。

- Web、ログイン、管理画面、ブラウザ用 API、OAuth の同意画面、静的ファイルを保護する。Cloudflare の `CF-Connecting-IP` を使用し、`X-Forwarded-For` は使わない。
- 外部 AI は `/mcp`、OAuth 検出、動的登録・交換・失効にアクセス可能。最初の同意は許可 IP のブラウザで行う。トークンや API キーの検証は継続する。Cron 用の 3 経路は専用鍵で認証する。
- 静的ファイルも dev では Worker を先に実行する。許可外の GitHub ランナーからは `403 IP_NOT_ALLOWED` を確認する。ログインの成功を装うための検査用例外は設けない。

## 本番のレート制限

[Worker 設定](../app/wrangler.json) の `ratelimits` から Pulumi が prd にバインディングを作る。初期値は Cloudflare の拠点・接続元 IP ごとに次のとおり。別枠なので認証が上限でも通常のページや MCP を利用できる。

| 対象 | 60 秒あたり |
| --- | ---: |
| Better Auth、OAuth の登録・認可画面 | 30 件 |
| MCP、OAuth の検出・トークン交換・失効 | 600 件 |
| その他の動的な Web、API | 240 件 |

超過時は `429` と `Retry-After: 60` を返す。IP や制限の設定が取得できないときは `503`。既存の OTP・Better Auth の上限も適用する。静的ファイルと内部 Cron は上記の対象外。共有 IP の利用者は枠を共有する。Cloudflare の分散カウンターは概算であり、厳密な課金上限には使わない。変更する場合は同じファイルの上限と Worker の境界値テストを一緒に更新する。

## 申請期間の自動反映

- PR は検証だけを行う。main への push は検証 → dev 反映と HTTPS 検査 → prd 反映と HTTPS 検査の順。リポジトリ変数 `TAKA_AUTO_DEPLOY_PRD=true` を明示し、同じコミットの dev 反映と HTTPS 検査が実際に成功した場合だけ、自動で prd に進む。手動で dev を選んだ場合は prd に連動しない。
- 自動・手動とも Pulumi の直前に対象ブランチの先頭と照合する。コミットが一致しなければ **Deployment superseded** と表示し、Pulumi を実行せず正常終了する。dev のスキップから prd に進むことはない。GitHub API の取得失敗・不正な SHA・デプロイの失敗はエラー扱いのまま後続を停止する。
- 申請が終わったら **Settings → Secrets and variables → Actions → Variables → Repository variables** の `TAKA_AUTO_DEPLOY_PRD` を `false` にする。次回から dev のみ自動反映する。自動反映はリポジトリ変数が `true` の場合だけ有効。未設定・削除・それ以外の値は手動のみとなる。既に開始した実行は別途確認する。
- prd の Environment と初回のスタック作成は事前に済ませる。自動実行ではスタックを初期化しない。手動実行は従来どおり main から `prd` の `preview` または `up` を選択できる。

## 初回準備

配布には [リポジトリの Secret](#同一ビルドの反映と公開確認) `TAKA_RELEASE_KEY` が必要。既存環境でもこのワークフローを main に入れる前に一度設定する。

1. 対象の Cloudflare アカウントで有効な DNS ゾーンと未使用のホスト名を選ぶ。既存のレコード、Worker、同名の D1 があれば、所有者と取込方針を確認する。パスキーの RP ID に使うのでホスト名は固定する。一般ユーザーのメールアドレス宛に送る本番環境には Workers Paid が必要。Workers Free ではアカウントに登録した確認済み宛先に限られる。[送信先の制限](https://developers.cloudflare.com/email-service/platform/limits/)を確認する。
2. 同じアカウントに state 専用の非公開 R2 バケットを用意する。対象バケット限定の Object Read & Write キーを作成する。公開アクセスや自動削除を設定しない。R2 の保全と暗号化パスフレーズの保管は別々に行う。
3. Cloudflare API トークンを対象アカウントと対象ゾーンに限定する。アカウントの Workers Scripts、D1、**Workers R2 Storage** の編集（Edit）、ゾーンの読み取り、Workers Routes と独自ドメイン設定に必要な DNS 編集を許可する。このトークンはデプロイにだけ使う。
4. 同じアカウントの [Cloudflare Email Service](https://developers.cloudflare.com/email-service/configuration/domains/) で送信元ドメインの Email Sending を有効にする。表示された DNS レコード（DKIM、SPF、バウンス処理用 MX など）を確認し、検証完了を待つ。送信ドメインの初期設定は手動で行う。受信用の Email Routing は不要。
5. GitHub の Settings → Environments で `dev` と `prd` を作る。`dev` と `prd` は `main` に制限し、利用できる場合は承認者を指定する。ブランチ保護では `verify` を必須にする。以下を環境に登録する。

| 種別 | 名前 | 値 |
| --- | --- | --- |
| Variables | `CLOUDFLARE_ACCOUNT_ID` | 32 桁の小文字の 16 進数 |
| Variables | `CLOUDFLARE_CUSTOM_DOMAIN` | ホスト名のみ。例 `taka.example.org` |
| Variables | `R2_STATE_BUCKET` | state 用バケット名、または `https://<account-id>.r2.cloudflarestorage.com/<bucket>`。バケット名を含まない URL は不可 |
| Variables | `TAKA_EMAIL_FROM` | 有効化した送信元アドレス。ドメインだけなら `example.org` → `noreply@example.org` |
| Secrets | `CLOUDFLARE_API_TOKEN` | Cloudflare リソース管理と D1 適用用 |
| Secrets | `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | state 専用キーのペア |
| Secrets | `PULUMI_CONFIG_PASSPHRASE` | state の秘密値を暗号化する固定の乱数 |
| Secrets | `BETTER_AUTH_SECRET`, `TAKA_CRON_SECRET` | 用途別の独立した乱数。パスフレーズも含め `openssl rand -hex 32` を毎回別に実行 |
| Secrets | `WHITELIST_IPS` | dev のみ。許可する IP アドレスをカンマ区切りで指定 |
| Secrets | `TAKA_ADMIN_EMAILS` | 初回管理者用。任意。登録後に空にし再反映する。[権限の設定](admin.md) |
| Secrets | `TAKA_VAPID_JWK` | 任意。未設定ならPulumiが環境別に自動生成し維持する。既存のP-256秘密鍵を引き継ぐ場合のみJWK全体を指定。[プッシュ通知の設定と確認](web-push.md) |

Pulumi が Web Worker にだけ [`send_email` バインディング](https://developers.cloudflare.com/email-service/configuration/send-bindings/) を `EMAIL` という名前で設定する。送信元を `TAKA_EMAIL_FROM` の 1 件に制限し、確認コードと通知に共用する。メール送信用の API キーは不要。ローカルの Worker テストは Miniflare のメール保存先から確認コードと通知本文を取得する。外部には配信しない。

`BETTER_AUTH_URL` と `TAKA_ORIGIN` はホスト名から生成する。Pulumi の秘密値を Worker の secret_text に割り当てる。秘密値をログや Git、ビルド時の環境に含めない。CI 用の認証情報をアプリには渡さない。

## リリース

- PR は検証のみ。main への push（マージを含む）は検証後に dev の既存スタックへ自動で `up` を実行し、申請期間に自動反映を明示的に有効にした場合はその成功後に prd へも反映する。手動実行と同じ排他制御を使い、反映前にブランチの先頭が変わっていれば **Deployment superseded** としてスキップする。初回構築や手動の差分確認は次の手順で行う。GitHub Actions の **CI and Cloudflare** → **Run workflow** で `main` と `target`（既定 `dev`）を選び、最初は `preview` を実行する。初回だけ `create_stack` をオンにして R2 の空スタックを作成する。以後はオフにする。preview ではアプリ用リソースと D1 のデータは変更しない。SQL の内容は別途 `app/drizzle` の差分で確認する。
- 置換・削除や予期しない公開先がないか確認し、同じ環境・同じコミットで `up` を実行する。検証成功と選択したブランチの先頭であることを確認してから、D1 と添付用 R2 の作成・確認 → スタック出力の UUID で未適用 SQL を実行 → Web、ドメイン、Cron の順で反映する。`app/wrangler.json` の仮 ID はローカル用。D1、添付用 R2、Worker、ドメインは Pulumi の削除保護付き。
- prd では `/`、`/login`、`/brand/icon.svg` の 200 と未認証の `/api/tasks` の 401 を確認する。dev ではこの 4 経路の IP 制限を確認する。両環境で OAuth の検出と未認証の MCP の 401 を確認する。初回は DNS と TLS の反映後に、実メールの OTP、パスキー、MCP、Cron の実行履歴も確認する。401 の確認はアプリのシステムログに残る場合がある。
- 新規 D1 への既存 SQLite データの転送は自動化していない。既存利用者の移行時は[移行手順](database.md#d1-に切り替える際の手順)に従う。

### 開いたままのボードで反映を検知する

ビルド時に `boardRelease` でアカウントメニューと更新確認用の版を一緒に決める。GitHub Actions 上で正の安全な整数の実行番号と40桁の小文字の16進コミット ID が揃うと、メニューに対象コミットの日付と同じ実行番号を表示する。条件を満たさない場合はメニューを開発版とし、API は `null` を返し、更新確認用のスクリプトは読み込まない。

認証済みボード HTML は、同じビルドから配信される `GET /api/release` と版を比較する。API は版の順序とコミット ID の先頭16桁だけを返し、認証情報・ボードデータを読み取らずキャッシュもしない。[GitHub Actions の同一ワークフローの実行番号](https://docs.github.com/ja/actions/reference/workflows-and-actions/variables)を順序に使う（リトライでは番号が変わらない）。dev と prd はそれぞれ自分の配信元を確認し、GitHub の未配信のビルドは見ない。ローカルビルドで版がない場合は案内しない。ワークフローを別の新規ワークフローに置き換える場合は、順序が継続するよう版を移行する。

前面表示・接続時だけ、通常5分ごとに確認する。別のコミットの新しい版を確認したときだけ、アカウントアイコンに点を出し、設定メニューに未送信の入力への注意と更新の選択肢を表示する。ブラウザーの「更新する」と単独起動のPWAの「アプリを更新」は、現在のURLのまま同じ画面を再読み込みする。「あとで」は入力を残して、そのタブで同じ版を見送る。プッシュ用 Service Worker は通知専用で、画面の更新やキャッシュは扱わない。

## 障害対応

- 旧 Worker も動作する追加型の移行を先にリリースし、削除は後続リリースに分ける。既存 D1 の変更前にはバックアップと Time Travel の復旧可能時点を確認する。適用失敗時は公開を止める。適用済み SQL を確認し原因を直してから再実行する。
- 公開後の検査失敗で自動復元は行わない。緊急時は Workers の Deployments から互換性のある直前のバージョンに戻し、main の修正を再反映する。D1 のデータは別管理。復旧時点以降の書き込みを確認してから復元を判断する。
- Cron Trigger は provider の削除操作で Cloudflare に残る。停止時はスケジュールを空にして反映し、管理画面で実行停止を確認する。[日次生成の再実行](schedules.md)・[通知の監視](notifications.md)も参照。

## ローカル検証

Node.js 24、Bun 1.4.5、Pulumi CLI 3.280.0 と Cloudflare provider 6.25.0 を使う。OpenNext による設定の混入を防ぐため、`.env.local` や `.dev.vars` がないクリーンな作業ツリーを使う。次のコマンドでは本番の資格情報は不要。

```sh
bun install --frozen-lockfile
bun run lint && bun run typecheck && bun run test && bun run build
(cd app && node tests/planning-mutations.mjs)
bun run --cwd mcp test:mutation && bun run --cwd infra test:mutation
node_modules/.bin/playwright install chromium
bun run test:e2e
(cd app && ../node_modules/.bin/wrangler d1 migrations apply DB --local)
bun run --cwd app build:worker && bun run --cwd app test:worker
bash infra/test-preview.sh
```

## 公開リポジトリの保護

- PR と main は依存のインストール前に Gitleaks で HEAD の履歴を検査する。標準の検出規則に TAKA の API キー、OAuth トークン、VAPID 秘密鍵、デプロイ設定を加える。検出時は値を伏せて停止する。漏えい時は該当の鍵を失効・再発行し、ログや過去のコミットも調査する。
- 手元でも GitHub の Settings → Emails から非公開とプライベートメールでの push 禁止を有効にする。表示された noreply アドレスをこのリポジトリの `git config --local user.email` に指定し、信頼した main で `bash infra/ci/setup-hooks.sh` を実行する。既存フックは置換しない。Linux x64 以外では先に Gitleaks 8.30.1 をインストールする。検査規則を更新したら再度セットアップする。
- コミット前に作成者とコミット実行者の両方、ステージ済みの変更を検査する。過去の履歴や別のクローンには適用されない。画像やログ内の個人情報も公開前に確認する。
- 管理者は信頼したローカル環境の gh で `node infra/ci/protect.mjs` を実行し、不足時は `node infra/ci/protect.mjs --apply` で適用と再確認を行う。main には PR と最新の verify を要求し、削除・強制 push を禁止する。dev と prd は main に限定し、Secret scanning と Push protection を有効にする。既存の別の保護設定とは自動で置換しない。適用途中に停止した場合は設定を再確認する。管理トークンを Actions に追加しない。
- ローカル再現は `bash infra/ci/scan.sh history` と `bash infra/ci/test-scan.sh` をフルクローンで実行する。GitHub の Secret scanning は独立した保護機能であり、TAKA 固有の正規表現はリポジトリの検査で扱う。

## 検証の実行単位

- 同じ PR の追加 push は古い実行を取り消す。main・手動実行は実行番号ごとに分け、反映中の環境の排他制御を維持する。
- 履歴検査に成功すると静的検査・テスト・ビルド、変異検査、Worker・Pulumi、Playwright の4分割を並行して実行する。Playwright は各ランナーのローカルDBで動き、1分割ごとに1ワーカーを使う。全分割の結果を残す。
- 必須チェックは従来どおり `verify`。上流の失敗・キャンセル・スキップを成功扱いしない。Gemini 単独疎通の経路は独立している。
- 特定の分割を再現する例は `bun run test:e2e --shard=2/4`。全体の確認には従来の分割指定なしのコマンドを使う。
- 環境ジョブ開始前にも対象ブランチの先頭を照合し、古い実行の準備を省く。環境の排他待ち中に先頭が変更される可能性があるため、反映直前にも確認する。

## E2E 失敗時の調査

失敗した分割ごとに Actions の Artifacts に `e2e-実行回-分割番号` を3日間保存する。公開される `report.json` は件数、失敗したテストファイル・行、時間、失敗区分のみに絞る。Playwright がレポートを生成できなければ `reportUnavailable` を記録する。

- 詳細が必要な場合は管理端末で age 1.4.0 の `age-keygen -o taka-e2e.key` をリポジトリの外で実行する。`age-keygen -y taka-e2e.key` の公開鍵1行を GitHub Actions のリポジトリ変数 `TAKA_E2E_RECIPIENT` に設定する。秘密鍵は管理端末に保管し GitHub へ登録しない。
- 設定時に失敗したテストのスクリーンショットと Trace、詳細 JSON をまとめて暗号化する。公開鍵なしでは画像・Trace を収集しない。暗号化に失敗しても平文の詳細をアップロードしない。
- 管理端末でダウンロードしたファイルを空のディレクトリで `age -d -i /安全な場所/taka-e2e.key details.tar.gz.age | tar xzf -` で展開し、`node_modules/.bin/playwright show-trace <trace.zip のパス>` で調査する。検証用データを使い、復号した画像・通信記録を PR に転載しない。

## 同一ビルドの反映と公開確認

Next.js はサーバー用の鍵をビルド時に生成する。公開リポジトリでは第三者も配布ファイルを取得できるため、Actions の Artifact に保存するのは GnuPG で暗号化した `release.tar.gz.gpg` だけとする。

- 初回は管理者の端末で `node infra/ci/setup-release-key.mjs --apply` を実行する。リポジトリの Actions Secret `TAKA_RELEASE_KEY` がなければ独立した32バイトの乱数を16進64桁で登録する。値を表示せず、既存の鍵は更新しない。環境別の同名 Secret は作らない。
- PR では鍵を読み込まず、配布ファイルを保存しない。main からの配布で鍵が未設定、書式不正、暗号化または復号に失敗した場合は処理を止める。変更時は進行中の配布が終わるまで待つ。古い配布物の再利用には変更前の鍵が必要になるため、変更後は検証からやり直す。
- 手元のインフラテストには GnuPG 2.2.7 以降を使う。テストでは一時的な模擬鍵を生成する。

Worker と Pulumi の検証後に、配布対象の Web Worker・静的ファイル・Cron・Pulumi プログラム・リリース情報だけをアーカイブする。PR はパッケージ作成まで試す。push と手動実行では同じ実行の artifact ID と SHA-256 を dev・prd で共用する。各環境のバインディングや秘密は反映時に設定する。

取得時は GitHub のダイジェストと復号したアーカイブの SHA-256 を検査し、復元後はビルド番号とコミット先頭16桁を照合する。不一致では Pulumi と D1 適用に進まない。保存期間は3日間。期限切れ時は必要な最新の実行全体をやり直す。

反映後は prd の `/api/release`、dev は公開済みの MCP メタデータに付く `X-TAKA-Release` でビルドを照合する。値は実行番号とコミット先頭16桁。dev の `/api/release` は IP 制限を維持し、許可外からの拒否も確認する。前の版が返り続ける場合は失敗として扱う。

## 本番反映の安全設定と通知

**切り替え前に確認すること**　申請中も本番の自動反映を続ける場合は、先に GitHub のリポジトリ変数 `TAKA_AUTO_DEPLOY_PRD` を `true` にする。未設定なら手動反映に切り替わる。dev・prd の手動操作と Gateway 疎通は main を選ぶ。環境自体のブランチ制限も別途設定する。

- D1 は適用済みの SQL を書き換えず連番で追加する。CI はフルクローンで比較元の履歴と照合し、0039 までのレビュー済みスキーマから SQLite のメモリ DB で再現する。手元の確認は `MIGRATION_BASE=$(git rev-parse origin/main) node infra/ci/migrations.mjs` をコミット後に実行する。
- 自動通過する新規 SQL はテーブル・インデックス・ビュー作成と列追加に限定する。必須列の追加には非 NULL の既定値を要求する。既存行に対する制約、既存 Worker との互換性、空き容量は別途レビューする。削除・改名・データ更新・トリガー変更などを含む場合は自動反映を止め、復旧時点と復旧手順を確認し、独立した移行計画をレビューする。基準コミットの更新にはレビュー済みの移行結果が必要。検査を無効化して通さない。
- main の push または手動 up で検証・反映に失敗した場合、Actions に失敗工程と実行リンクを記録する。GitHub の通知設定で Actions 失敗通知を有効にする。PR・手動 preview・キャンセル・先頭変更によるスキップは外部通知の対象外。
- Slack への通知は任意。運用チャンネルの Incoming Webhook をリポジトリ Secret `TAKA_DEPLOY_ALERT_WEBHOOK` に設定する。許可先は `hooks.slack.com` のみでリダイレクトは拒否する。未登録時は外部送信しない。通知には工程と実行リンクだけを載せ、応答本文やログは出さない。
