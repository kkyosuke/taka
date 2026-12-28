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

本番用のアプリは Next.js を OpenNext でビルドする。Web、MCP、管理画面、Better Auth がリクエスト単位で同じ D1 に接続する。公開先は HTTPS の独自ドメインのみ。両 Worker の workers.dev とプレビュー URL は無効にする。Cron には DB、メール送信バインディング、外部公開用のルートを持たせない。日次生成は日本時間 0 時、メール配信は毎分、添付の移行と回収は5分ごと、課金状態の Stripe 突き合わせ同期は毎時（17 分）。

## 環境の選択

dev と prd の各デプロイ用トークンにアカウントの **AI Gateway Edit**（および Gemini Live 用の `AI_GATEWAY_TOKEN` を Pulumi で自動発行する場合は **Account API Tokens Edit**）を追加する。Pulumi は環境ごとに別の認証付き Gateway を作成し、GitHub Actions Secret の `GEMINI_API_KEY` がある場合だけ対象の Web Worker に AI バインディング・鍵・`AI Gateway Run` 専用トークンを設定する。リポジトリの Secret を共用でき、同名の環境 Secret が優先される。反映後に接続だけを確認する場合は [疎通確認手順](intake-runner.md#gemini-の疎通を確認する) に沿って対象環境と `action=gateway-check`（Live 用は `action=live-gateway-check`）を手動で選択する。prd は `main` または `v*` タグ限定。疎通確認では以下のデプロイ処理は実行されない。

| GitHub Environment・Pulumi スタック | Web | Cron | D1 | 反映・手動実行の対象 |
| --- | --- | --- | --- | --- |
| `dev` | `taka-web-dev` | `taka-schedules-dev` | `taka-dev` | `main` への push で自動反映／手動はリポジトリのブランチ |
| `prd` | `taka-web` | `taka-schedules` | `taka-prd` | `v*`（SemVer）タグ作成で自動反映／手動 `preview`・`gateway-check` は `main` または `v*` タグ、手動 `up` は `v*` タグ限定 |

図の名前は本番用。ホスト名と各種秘密鍵は環境ごとに別の値を使う。PR では秘密情報を使わず簡易検証のみ行い、`main` へのマージ時に全件検証とローカルのプレビュー・`dev` 反映・`releasable` の記録まで実行する。本番反映は `releasable` が完了したコミットに SemVer タグ（`vMAJOR.MINOR.PATCH`）を作成したときだけ実行する。

Pulumi の `cloudflare.getZones` がアカウント ID とホスト名から Zone ID を取得する。例えば `taka.dev.example.org` はホスト名全体、`dev.example.org`、`example.org` の順に完全一致を検索する。対象アカウントの有効なゾーン 1 件を確認できない場合は停止する。ゾーンの手入力は不要。該当なし・403 の場合は対象ゾーンの `Zone Read` とトークンのリソース範囲を確認する。複数階層のサブドメインは、対象ホストをカバーするエッジ証明書も確認する。

## 添付と成果物の R2 移行

1. マージ前に dev と prd の各 GitHub Environment の `CLOUDFLARE_API_TOKEN` が、対象アカウントの **Workers R2 Storage → Edit** を持つことを確認する。既存トークンを差し替える場合は D1 や Workers の既存権限も維持する。Pulumi の state 専用キーの権限拡張や、Web 用のアクセスキーの追加は不要。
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

Pulumi が Web Worker の `TAKA_SIGNUP_POLICY` を設定する。`dev` では `infra/config.ts` に登録した 2 件の SHA-256 ハッシュをカンマ区切りで渡し、小文字化したメールアドレスのハッシュがいずれかに一致した場合だけ新規登録を許可する。公開ページ用の `TAKA_USER_WHITELISTS` とは独立して管理する。別名（`+` 付きなど）は許可しない。許可先の更新時は平文をコミットせず、前後の空白や改行を除いた小文字のアドレスからハッシュを再計算する。ハッシュは候補の照合ができるため、本人確認には引き続きメール認証を使う。

登録制限は確認コードの発行前とユーザー作成直前に適用する。従来の単一ハッシュも受け付ける。設定の欠落時や、空欄または不正なハッシュが 1 件でもある場合は新規登録を拒否する。既存アカウントのログインは維持し、運営者権限とは独立して判定する。`prd` とローカルは `open`。登録拒否と OTP はデプロイ前の Worker テストで確認する。

## dev の Cloudflare Access 保護

`dev` ではアプリ利用時の IP 制限を行わず、本番と同じ条件で動作させる。一方で、本番で認証なしに閲覧できる公開ページ（`/`、`/site/*`、`/terms`、`/privacy`、`/tokushoho`、`/demo`、`/demo/preview.html`、`/demo.mp4`、`/demo.webm`、`/demo.webp`、`/onboarding-demo.mp4`、`/onboarding-demo.webm`、`/onboarding-demo.webp`、`/recordings/*`、`/robots.txt`、`/sitemap.xml`、`/ogp.png`、`/.well-known/openai-apps-challenge`、存在しない URL など）は Pulumi が管理する Cloudflare Access（`ZeroTrustAccessPolicy` と `ZeroTrustAccessApplication`）で保護する。

- GitHub の `dev` Environment の Secret `TAKA_USER_WHITELISTS` に許可するメールアドレスをカンマ区切りで設定する。未設定や不正な形式では反映を止める。値はリポジトリやログに書かず、Pulumi の secret として管理する。
- `dev` の `CLOUDFLARE_API_TOKEN` にはアカウントの **Access: Apps and Policies → Edit** を付与し、対象アカウントで Cloudflare Zero Trust とログイン方法（One-time PIN など）を有効にしておく。
- ホスト全体を対象とする 1 件の Self-Hosted アプリを作成し、日常利用するアプリ本体・認証・API・MCP・PWA 用資産（`/app`、`/_admin`、`/account`、`/consent`、`/login`、`/register`、`/invite/*`、`/oauth/*`、`/api/*`、`/mcp`、`/.well-known/oauth-*`、およびボード・管理画面・PWA 用の静的資産）だけを Public Path Override（`behavior: "public"`）でバイパスする。これによりアプリ利用、MCP 接続、および Stripe Webhook（`POST /api/billing/webhook`、`Stripe-Signature` の HMAC 署名検証）に追加の Cloudflare Access 認証は不要となる。
- Access のポリシーとアプリケーションは Worker 反映より先に適用する。検索エンジン対策の多層防御として、`dev` のすべての Worker 応答には `X-Robots-Tag: noindex, nofollow` を付与する。`dev`・`prd` とも静的ファイル配信には `runWorkerFirst: false` を使う。

## Stripe 課金リソース（Pulumi 管理）

価格を改定するときは、[価格改定ルール](pricing-policy.md)に沿って継続中の各契約に適用する料金と割引を確認する。

Stripe アカウントの作成・本人確認・銀行口座登録などの初期設定は Stripe 側（または Stripe MCP）で行い、商品・価格・Webhook・Customer Portal 設定は [infra/stripe.ts](../infra/stripe.ts) で Pulumi（`pulumi-stripe` プロバイダー）が環境ごとに管理する。

- 各 GitHub Environment の Secret `STRIPE_SECRET_KEY` を設定すると、Pulumi が次を自動作成し Web Worker にバインディングする。
  - 新規の税込月額 Price（`STRIPE_PRICE_*_MONTHLY`）は Standard ¥500、Pro ¥2,000、Apex ¥6,000。初回の Checkout は `STRIPE_INTRO_COUPON_ID`（30% OFF、6か月間）を使用し、それぞれ ¥350、¥1,400、¥4,200 になる。従来の継続クーポンおよび v3 クーポンはリソースを残し、新規契約には渡さない。新しい環境変数に継続クーポンの ID を流用しない。Pro・Apex も旧契約と区別するため v4 ID を使用する。
  - 既存の月額 Price（`STRIPE_PREVIOUS_PRICE_*_MONTHLY`）と全プラン用 50% OFF（`STRIPE_PREVIOUS_RELEASE_COUPON_ID`）に加え、初期の割引済み Price・対象限定クーポン（`STRIPE_LEGACY_*`）も `retainOnDelete: true` で保護する。既存の契約や請求書は書き換えない。新旧の ID とクーポンは同じデプロイで反映する。旧料金の設定が一部だけ存在する場合や現行クーポンがない場合、課金機能は利用不可となる。
  - **WebhookEndpoint**: `https://<独自ドメイン>/api/billing/webhook` を作成し、生成された署名シークレットを `STRIPE_WEBHOOK_SECRET` として secret バインディングへ自動注入する。
  - Customer Portal（`STRIPE_PORTAL_CONFIGURATION_ID`）では請求履歴の確認、支払い方法の更新、期間末解約を有効にする。プラン変更は契約別に価格を判定する TAKA 内で行う。
- 環境ごとの鍵種別は [infra/config.ts](../infra/config.ts) で検証する。`dev` は `sk_test_` / `rk_test_` のみ、`prd` は `sk_live_` / `rk_live_` のみを許可し、逆環境の鍵は反映前に拒否する。
- `STRIPE_SECRET_KEY` 未設定時は、`dev` ではローカル同様に直接切替モード、`prd` ではフェイルクローズ（503・準備中表示）となる。

## レート制限（dev・prd）

[Worker 設定](../app/wrangler.json) の `ratelimits` から Pulumi が `dev` と `prd` の両環境に同じ上限でバインディングを作る。Workers のレート制限の `namespace_id` はアカウント単位で共有されるため、環境間の干渉を防ぐ目的で `dev` では `namespace_id` を `+100` した値（`40201`〜`40205`、`prd` は `40101`〜`40105`）を使う。初期値は Cloudflare の拠点・対象キーごとに次のとおり。別枠なので認証が上限でも通常のページや MCP を利用できる。

| 対象 | 集計単位 | 60 秒あたり |
| --- | --- | ---: |
| Better Auth、OAuth の登録・認可画面 | 接続元 IP | 30 件 |
| MCP、OAuth の検出・トークン交換・失効 | 接続元 IP | 600 件 |
| その他の動的な Web、API | 接続元 IP | 240 件 |
| プッシュ通知のテスト送信（`PUSH_TEST_LIMIT`） | ユーザー ID | 3 件 |
| ハヤテに聞く・ざっくり依頼の Gemini 確認（`AI_LIMIT`） | ユーザー ID | 10 件 |

超過時は `429` と `Retry-After: 60` を返す。IP や制限の設定が取得できないときは `503`（自動振り分けの Gemini 確認では見送り扱い）。既存の OTP・Better Auth の上限も適用する。静的ファイルと内部 Cron は上記の対象外。IP 単位の枠は共有 IP の利用者が枠を共有するが、`PUSH_TEST_LIMIT` と `AI_LIMIT` はログイン中のユーザー ID ごとに独立して集計する。Cloudflare の分散カウンターは概算であり、厳密な課金上限には使わない。変更する場合は同じファイルの上限と Worker の境界値テストを一緒に更新する。

## リリースフローとタグ保護（SemVer）

- **PR**: 簡易検証（資格情報・D1 移行検査、`checks` の Lint・型・単体/結合・ビルド・`@api`・影響時のみローカル D1 移行と Worker ビルド/テスト、差分に紐づくミューテーション、および変更済み・関連・共通 UI/CLS の `app/tests/*.spec.ts`）を実行し、`verify` で判定する。
- **`main` へのマージ（push）**: 全件検証（`checks` 全工程・全ミューテーション・Playwright 8 分割）→ `verify` → `dev` 反映と HTTPS 検査 → **`releasable`** の順に実行する。`dev` の反映が古いコミットでスキップされた場合や失敗した場合は `releasable` を記録しない。`main` から `prd` への自動反映は行わない。
- **本番（`prd`）リリース**: `releasable` が成功した `main` コミットにセマンティックバージョニングのタグ（`vMAJOR.MINOR.PATCH`、例 `v0.1.0`）を作成して push（または GitHub Release を作成）する。
  - `release_tag` が厳密な SemVer 形式、タグが指すコミット SHA、`main` 履歴への到達性、既存の SemVer タグより古くないこと、GitHub Actions（`integration_id: 15368`）による `releasable` 成功、`ci.yml` の `main` push 実行で作成した有効な配布物の存在をすべて照合する。
  - `deploy_prd` は `main` の検証済み実行から同一の配布物を `artifact-ids` とダイジェスト照合で復元（再ビルドなし）し、反映直前に最新 SemVer タグであることを再確認したうえで `TAKA_RELEASE_VERSION=vX.Y.Z` を付与して `prd` に反映・HTTPS 検査する。
- 自動・手動とも反映直前に最新性を照合し、より新しいコミット（`dev`）やより新しい SemVer タグ（`prd`）があれば **Deployment superseded** と表示して Pulumi を実行せず正常終了する。GitHub API の取得失敗・不正な SHA/タグ・検証不足はエラーで停止する。
- **GitHub 側の保護設定（管理者）**:
  1. **Settings → Rules → Rulesets → New ruleset → New tag ruleset** で `v*` タグ（`refs/tags/v*`）を対象に Active なタグルールセットを作成する。**Restrict updates**・**Restrict deletions**・**Block force pushes** を有効化し、**Require status checks to pass** に **`releasable`**（ソース **GitHub Actions**）を追加する（**Do not require status checks on creation** はオフのままにする）。これにより `releasable` 未完了のコミットへの `v*` タグ作成自体を GitHub が拒否する。
  2. **Settings → Environments** で `dev` の Deployment branches and tags に `main`（必要に応じて開発ブランチ）、`prd` にタグ `v*`（`main` から手動 `preview` / `gateway-check` を実行する場合はブランチ `main` も追加。他のブランチ・タグは許可しない）を設定する。
  3. 初回のスタック作成や手動の差分確認は `main`（`preview`）または `v*` タグ（`preview` / `up`）から **Run workflow** を実行する。設定状況は `node infra/ci/protect.mjs` で読み取り専用に監査できる。

## 初回準備

1. 対象の Cloudflare アカウントで有効な DNS ゾーンと未使用のホスト名を選ぶ。既存のレコード、Worker、同名の D1 があれば、所有者と取込方針を確認する。パスキーの RP ID に使うのでホスト名は固定する。一般ユーザーのメールアドレス宛に送る本番環境には Workers Paid が必要。Workers Free ではアカウントに登録した確認済み宛先に限られる。[送信先の制限](https://developers.cloudflare.com/email-service/platform/limits/)を確認する。
2. 同じアカウントに state 専用の非公開 R2 バケットを用意する。対象バケット限定の Object Read & Write キーを作成する。公開アクセスや自動削除を設定しない。R2 の保全と暗号化パスフレーズの保管は別々に行う。
3. Cloudflare API トークンを対象アカウントと対象ゾーンに限定する。アカウントの Workers Scripts、D1、**Workers R2 Storage**、**AI Gateway**、**Account API Tokens**（`GEMINI_API_KEY` 設定時に Pulumi が `AI Gateway Run` 専用トークンを自動発行するため。手動 `AI_GATEWAY_TOKEN` で上書きする場合は不要）、および `dev` は **Access: Apps and Policies** の編集（Edit）、ゾーンの読み取り、Workers Routes と独自ドメイン設定に必要な DNS 編集を許可する。このトークンはデプロイにだけ使う。
4. 同じアカウントの [Cloudflare Email Service](https://developers.cloudflare.com/email-service/configuration/domains/) で送信元ドメインの Email Sending を有効にする。表示された DNS レコード（DKIM、SPF、バウンス処理用 MX など）を確認し、検証完了を待つ。送信ドメインの初期設定は手動で行う。受信用の Email Routing は不要。
5. GitHub の Settings → Environments で `dev` と `prd` を作る。`dev` は `main`（必要に応じて信頼できる開発ブランチ）、`prd` は `v*` タグ（および `preview` / `gateway-check` 用の `main`）に制限し、利用できる場合は承認者を指定する。ブランチ保護では `main` に `verify`、タグルールセットでは `v*` に `releasable` を必須にする。以下を環境に登録する。

| 種別 | 名前 | 値 |
| --- | --- | --- |
| Variables | `CLOUDFLARE_ACCOUNT_ID` | 32 桁の小文字の 16 進数 |
| Variables | `CLOUDFLARE_CUSTOM_DOMAIN` | ホスト名のみ。例 `taka.example.org` |
| Variables | `R2_STATE_BUCKET` | state 用バケット名、または `https://<account-id>.r2.cloudflarestorage.com/<bucket>`。バケット名を含まない URL は不可 |
| Variables | `TAKA_EMAIL_FROM` | 有効化した送信元アドレス。ドメインだけなら `example.org` → `noreply@example.org` |
| Variables | `TAKA_GITHUB_CLIENT_ID`, `TAKA_GITHUB_APP_SLUG` | 任意。[GitHub 連携](github-app.md) を有効にする環境で Client secret と一緒に設定 |
| Secrets | `TAKA_GITHUB_CLIENT_SECRET` | 任意。対応する GitHub App の Client secret |
| Secrets | `STRIPE_SECRET_KEY` | 任意（課金有効化時に設定）。`dev` は `sk_test_...` / `rk_test_...`、`prd` は `sk_live_...` / `rk_live_...`。設定すると Pulumi が Stripe 商品・価格・Webhook・Portal を自動構築する |
| Secrets | `CLOUDFLARE_API_TOKEN` | Cloudflare リソース管理と D1 適用用 |
| Secrets | `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | state 専用キーのペア |
| Secrets | `PULUMI_CONFIG_PASSPHRASE` | state の秘密値を暗号化する固定の乱数 |
| Secrets | `BETTER_AUTH_SECRET`, `TAKA_CRON_SECRET` | 用途別の独立した乱数。パスフレーズも含め `openssl rand -hex 32` を毎回別に実行 |
| Secrets | `TAKA_USER_WHITELISTS` | `dev` のみ。公開ページの Cloudflare Access で許可するメールアドレスをカンマ区切りで指定 |
| Secrets | `TAKA_ADMIN_EMAILS` | 初回管理者用。任意。登録後に空にし再反映する。[権限の設定](admin.md) |
| Secrets | `TAKA_VAPID_JWK` | 任意。未設定ならPulumiが環境別に自動生成し維持する。既存のP-256秘密鍵を引き継ぐ場合のみJWK全体を指定。[プッシュ通知の設定と確認](web-push.md) |
| Secrets | `AI_GATEWAY_TOKEN` | 任意。未設定で `GEMINI_API_KEY` がある場合は Pulumi が環境別に `AI Gateway Run` 権限のみの Account API Token を自動発行し、暗号化して Web Worker に注入する。手動発行した個別ゲートウェイ限定トークン（`Individual AI Gateway Run`）等で上書きする場合のみ指定。[疎通確認](intake-runner.md#gemini-live-realtime-websockets-の疎通を確認する) |

Pulumi が Web Worker にだけ [`send_email` バインディング](https://developers.cloudflare.com/email-service/configuration/send-bindings/) を `EMAIL` という名前で設定する。送信元を `TAKA_EMAIL_FROM` の 1 件に制限し、確認コードと通知に共用する。メール送信用の API キーは不要。ローカルの Worker テストは Miniflare のメール保存先から確認コードと通知本文を取得する。外部には配信しない。

`BETTER_AUTH_URL` と `TAKA_ORIGIN` はホスト名から生成する。Pulumi の秘密値を Worker の secret_text に割り当てる。秘密値をログや Git、ビルド時の環境に含めない。CI 用の認証情報をアプリには渡さない。

## CI の検証

`plan` が[テスト方針](testing.md#pr-の検証範囲)に沿って PR の検証範囲（`docs` / `pr-fast` / `pr-specs` / `full`）を決め、対象のジョブを並列に開始する。`main` への push とブランチからの手動 `preview`・`up` は常に `full`（全件実行）となる。ブランチ保護では `verify` を必須にする。計画や検証の失敗・キャンセル・予定外のスキップがあると `verify` は通らず、デプロイに進まない。`v*` タグ作成時は `main` で検証済みの `releasable` と成果物を `release_tag` で照合する。手動の `gateway-check` は疎通確認だけを行う。

全件実行では `test_impact` が8分割の計測結果（保存3日）を統合する。`main` の push だけで `test-impact-<SHA>` を30日間保存する。PR の `plan` は読み取り専用の `actions: read` で比較元と同じ SHA の成功した実行を検索し、対応表が使えなければ全件に戻す。`verify` は全件実行時に集約成功も要求する。

検証範囲を絞る前に `plan` で次の2点を検査する。履歴が取得できなければ停止する。

- Gitleaks 8.30.1 で HEAD からたどれる全履歴を検査する。検出値は伏せる。実際に資格情報を登録した場合は発行元で失効・交換して履歴への対応を相談する。評価用の固定ダミー値だけをファイルと値の一致で除外している。
- D1 は #288（`3ec4989`、0049 まで）と比較し、PR では対象ブランチ、push では直前のコミットとも比較する。番号順で末尾に追加し、SQLite 上で表・索引・ビューの作成、列追加、および `legal_next` トリガーで検証される `legal_document` への新規版の追記だけを許可する。必須列には NULL 以外の既定値を付ける。データ移行や表の再構築には既存 Worker との互換性、D1 の復元点、移行と復旧の手順を個別にレビューしてから `infra/ci/migrations.mjs` の基準を更新する。空の DB での検査だけで既存データへの一意制約などを保証できない。

ローカルではリポジトリのルートで実行する。Linux x64 用のツールは固定したチェックサムで検証する。

```bash
export RUNNER_TEMP="$(mktemp -d)"
bash infra/ci/install-gitleaks.sh "$RUNNER_TEMP/taka-tools"
export PATH="$RUNNER_TEMP/taka-tools:$PATH"
bash infra/ci/scan.sh history
bash infra/ci/test-scan.sh
MIGRATION_BASE="$(git rev-parse origin/main)" node infra/ci/migrations.mjs
bash infra/ci/install-age.sh "$RUNNER_TEMP/taka-tools"
bash infra/ci/test-age.sh
```

任意の `bash infra/ci/setup-hooks.sh` は確認済みの検査スクリプトを Git フックに複写する。コミット前にステージ済みの内容と作成者・コミット者の GitHub noreply アドレスを確認する。別のフックがある場合は既存設定を維持し `bash infra/ci/scan.sh staged` で確認する。管理者は `node infra/ci/protect.mjs` で `main` のルールセット、`v*` タグのルールセット（`releasable` 必須・更新/削除禁止）、`dev`/`prd` 環境の制限、シークレット保護を読み取り専用で点検できる。dev で main 以外の許可対象が信頼できるかは別途確認する。

| ジョブ | 検証内容 |
| --- | --- |
| `checks` | PR では Lint、型、単体・結合テスト、`@api` E2E、ビルドに加え、サーバー/Worker/D1/配信設定に影響する変更時はローカル D1 移行と Worker ビルド・テストも実行。`main`・手動実行（`full`）では加えて配布物の暗号化テスト、dev・prd のローカル Pulumi プレビュー、配布ファイルの作成と保存を実行 |
| `e2e_pr` | PR で変更された `app/tests/*.spec.ts` に加え、同名スペック・共通 UI/CLS・モバイルデッキ・課金・ハヤテ・公開サイト・管理画面の関連スペックを Playwright で並列実行 |
| `mutations` | `full` 時はアプリ・MCP・インフラの全件を実行。PR 時は変更差分に紐づくアプリスイート（`--suite`）および `mcp` / `infra` の該当ミューテーションのみ並列実行 |
| `e2e` | `full` 時のみ実行。Playwright Chromium がテストファイルを8組に分け、組ごとに別のランナーで実行する。SQLite とテストメールを共有するため、各組の中は1ワーカーで実行する |
| `e2e_ios` | `full` 時、および UI・PWA・iOS 関連ファイルを変更した PR で実行。Ubuntu 上の Playwright WebKit（iPhone 15 プロファイル）で `app/playwright.ios-suite.ts` の Mobile Safari E2E スイートを実行し、`verify` で結果を照合する |
| `releasable` | `main` への push で `verify`（全件テスト）と `deploy`（`dev` 反映＋HTTPS 検査）が両方成功したときにだけ成功を記録する。`v*` タグルールセットの必須チェック |
| `release_tag` | `v*` タグ（またはタグでの手動実行）で SemVer・`main` 履歴・`releasable`・最新性・検証済み成果物を照合する |

- これとは別に、UI・iOS 関連の変更を含む PR・`main` push および手動実行向けに [iOS Simulator MobileSafari smoke](../.github/workflows/ios-simulator.yml)（`macos-15`・Xcode iOS Simulator + Apple `safaridriver`）を備え、実 MobileSafari の基本動作と自動ズーム抑止をスモーク検証する。
- E2E は1組が失敗しても残りの組を最後まで実行する。例えば2組目はルートから `bun run test:e2e --shard=2/8` で再現できる。全件の実行は[ローカル検証](#ローカル検証)を参照。
- ランナーの一時障害など、同じコミットで再試行するときは **Re-run failed jobs** を選ぶ。成功した組を再実行せず、失敗したジョブと後続の判定をやり直せる。
- `verify` 自体は結果の集計だけを行う。所要時間は最初のジョブの開始から `verify` の完了までで比較する。

### 失敗時の診断と通知

- 失敗した E2E の組だけ、件数、ファイル名、行、失敗区分、所要時間を `report.json` にまとめ、3日間保存する。完全なレポート・画面・Trace は既定でアップロードしない。必要なら手元で `age-keygen` を使い、公開鍵だけを Repository variable `TAKA_E2E_RECIPIENT` に設定する。秘密鍵は手元に保管する。診断ファイルは `age -d -i key.txt -o details.tar.gz details.tar.gz.age` で復号する。復号したデータは公開しない。
- `main` の push、`v*` タグの push、および `main`・`v*` タグでの手動 `up` の失敗時は `release_failure` に注記を残す。Repository secret `TAKA_DEPLOY_ALERT_WEBHOOK` に Slack の Incoming Webhook を設定した場合だけ、失敗した段階と実行 URL を送る。PR、preview、中断、古い版のスキップでは送らない。

## リリース

- PR は簡易検証のみ。`main` への push（マージを含む）は全件検証後に `dev` の既存スタックへ自動で `up` を実行し、成功すると `releasable` を記録する。`prd` への反映は `releasable` 完了コミットに SemVer タグ（`vX.Y.Z`）を作成したときに実行する。
- `checks`（`full` 時）は検証した `app/.open-next/upload/worker.js`、`app/.open-next/assets`、`cron/dist/index.js`、`infra/dist/index.js` と版の照合用の `app/.generated/release.json` を `release.tar` にまとめる。`main` push と手動の差分確認・反映では GitHub Actions に 30 日間保存する。秘密情報は各環境の反映時に渡す。
- 配布物を暗号化する場合は診断用とは別の age 鍵を使う。まず dev と prd 両方の Environment secret `TAKA_RELEASE_IDENTITY` に同じ秘密鍵を登録し、その後 Repository variable `TAKA_RELEASE_RECIPIENT` に公開鍵を設定する。設定後は `release.tar.age` だけを保存し、鍵の欠落・復号失敗・版の不一致があれば停止する。公開鍵が未設定なら従来どおり `release.tar` を使う。鍵を切り替えたら古い実行の再試行ではなく、新しい実行で検証する。
- `deploy`（`dev`）は `verify` が渡す同一実行の成果物 ID で取得し、`deploy_prd`（`prd`）は `release_tag` が特定した `main` 実行の `run-id` と `artifact-ids` で同一の検証済み成果物を取得してダイジェスト照合・展開する。ID の欠落・取得失敗・不一致・期限切れでは反映を中止する。期限切れの場合は `main` の CI を再実行してからタグを切る。
- main への次の push で、前の push の検証をジョブ・E2E の組ごとにキャンセルする。同じ PR の次のコミットは古い PR 検証を中断する。別の PR、タグ push、**Run workflow**、**Re-run jobs** の検証は実行 ID ごとに分け、古い実行の再試行でも最新の検証を止めない。
- `deploy` と `deploy_prd` は手動実行と同じ環境別の排他制御を使う。各環境で実行中の1件は中断せず、待機中は最後にキューに入った1件だけを残す。反映直前に `dev` はブランチ先頭、`prd` は最新 SemVer タグが変わっていれば **Deployment superseded** としてスキップする。
- 初回構築や手動の差分確認は GitHub Actions の **CI and Cloudflare** → **Run workflow** で対象ブランチまたは `v*` タグと `target`（既定 `dev`）を選び、最初は `preview` を実行する。初回だけ `create_stack` をオンにして R2 の空スタックを作成する。以後はオフにする。preview ではアプリ用リソースと D1 のデータは変更しない。SQL の内容は別途 `app/drizzle` の差分で確認する。
- 置換・削除や予期しない公開先がないか確認し、`dev` は同じブランチ、`prd` は検証済みの `v*` タグで `up` を実行する。検証成功と最新性を確認してから、D1 と添付用 R2 の作成・確認 → スタック出力の UUID で未適用 SQL を実行 → Web、ドメイン、Cron の順で反映する。`app/wrangler.json` の仮 ID はローカル用。D1、添付用 R2、Worker、ドメインは Pulumi の削除保護付き。
- `prd` では `/`、`/login`、`/brand/icon.svg` の 200 と未認証の `/api/tasks` の 401 を確認する。`dev` では公開ページ（`/`、`/terms`、`/privacy`、`/tokushoho`、`/sitemap.xml`、`/.well-known/openai-apps-challenge`、`/demo`、`/demo.mp4`）が Cloudflare Access のログイン画面へ `302` リダイレクトすることを確認し、`/login`・架空のトークンを使った `/invite/[token]`・`/brand/icon.svg`・`/taka.webmanifest` の 200、未認証の `/api/tasks` の 401、およびすべての Worker 応答の `X-Robots-Tag: noindex, nofollow` を確認する。両環境で OAuth の検出と未認証の MCP の 401 を確認し、実行番号とコミット先頭16桁（タグ配信時は `version` の SemVer タグも含む）を `/api/release` と照合する。初回は DNS と TLS の反映後に、実メールの OTP、パスキー、MCP、Cron の実行履歴も確認する。401 の確認はアプリのシステムログに残る場合がある。
- 新規 D1 への既存 SQLite データの転送は自動化していない。既存利用者の移行時は[移行手順](database.md#d1-に切り替える際の手順)に従う。

### 開いたままのボードで反映を検知する

ビルド時に `boardRelease` でアカウントメニュー・PC 設定サイドバーと更新確認用の版を決める。GitHub Actions 上で正の安全な整数の実行番号と40桁の小文字の16進コミット ID が揃うと、`dev` などタグ未指定の配信では対象コミットの日付と実行番号を「バージョン YYYY.MM.DD（ビルド N）」と表示する。本番の `v*` タグ反映では Worker バインディング `TAKA_RELEASE_VERSION` に渡した SemVer（例 `v0.1.0`）を `/app` の画面表示（「バージョン v0.1.0」）と `GET /api/release` の `version` に反映する。条件を満たさないローカルビルドではメニューを「バージョン 開発版」とし、API は `null` を返し、更新確認用のスクリプトは読み込まない。

認証済みボード HTML は、同じビルドから配信される `GET /api/release` と版を比較する。API は版の順序・コミット ID の先頭16桁（本番タグ時は `version`）だけを返し、認証情報・ボードデータを読み取らずキャッシュもしない。[GitHub Actions の同一ワークフローの実行番号](https://docs.github.com/ja/actions/reference/workflows-and-actions/variables)を順序に使う（リトライでは番号が変わらず、本番のタグ昇格時も `main` で検証したビルドの順序を維持する）。dev と prd はそれぞれ自分の配信元を確認し、GitHub の未配信のビルドは見ない。ローカルビルドで版がない場合は案内しない。ワークフローを別の新規ワークフローに置き換える場合は、順序が継続するよう版を移行する。

前面表示・接続時だけ、通常5分ごとに確認する。別のコミットの新しい版を確認したときだけ、アカウントアイコンに点を出し、設定メニューに未送信の入力への注意と更新の選択肢を表示する。ブラウザーの「更新する」と単独起動のPWAの「アプリを更新」は、現在のURLのまま同じ画面を再読み込みする。「あとで」は入力を残して、そのタブで同じ版を見送る。プッシュ用 Service Worker は通知専用で、画面の更新やキャッシュは扱わない。

## 障害対応

- 旧 Worker も動作する追加型の移行を先にリリースし、削除は後続リリースに分ける。既存 D1 の変更前にはバックアップと Time Travel の復旧可能時点を確認する。適用失敗時は公開を止める。適用済み SQL を確認し原因を直してから再実行する。
- 公開後の検査失敗で自動復元は行わない。緊急時は Workers の Deployments から互換性のある直前のバージョンに戻し、main の修正を再反映する。D1 のデータは別管理。復旧時点以降の書き込みを確認してから復元を判断する。
- Cron Trigger は provider の削除操作で Cloudflare に残る。停止時はスケジュールを空にして反映し、管理画面で実行停止を確認する。[日次生成の再実行](schedules.md)・[通知の監視](notifications.md)も参照。

## ハヤテの実モデル評価

[専用の Actions](../.github/workflows/hayate-evals.yml) は、同じリポジトリから main に向けた人の PR が対象。作成者が OWNER、MEMBER、COLLABORATOR のいずれかで、下書きでなく、PR 全体の差分に対象パスが含まれるときに実行する。対象はモデル、プロンプト、ツール、会話・検索・自動振り分け関連のコード、評価用コードとワークフロー。CSS や文書だけの PR では起動しない。新しい実行で古い実行をキャンセルする。

- GitHub の Environment `ci` に評価専用の `GEMINI_API_KEY` を登録する。評価ステップだけで使う。GitHub は同名の Environment Secret がない場合にリポジトリ等の Secret も参照するため、本番の鍵は `prd` に限定する。評価は PR のコードを実行する。書き込み権限の付与先を確認し、必要に応じて `ci` の承認ルールを設定する。
- [評価スクリプト](../app/scripts/ai-eval/run.ts) はメモリ上の SQLite に作った架空のタスクと [固定の質問](../app/scripts/ai-eval/cases.ts) を使う。実際の会話処理と担当候補の判断から、CI 専用の通信処理を通じて Google の Gemini API を直接呼ぶ。Cloudflare への反映や実ボードの読取りは行わない。Worker と AI Gateway の接続確認は [従来の疎通確認](intake-runner.md#gemini-の疎通を確認する) で行う。
- 23 ケースを直列で評価し、ケース間に7秒待つ。詳細の再照会を含めて1実行につき最大25リクエスト。再試行はしない。再実行ごとに Google 側で料金や割り当てが発生し得る。月間の上限は別途 Google 側で管理する。
- 条件の継承と表示順からの詳細取得は、架空の配信テスト1週間分を含む共通の長い会話から別々の質問に進む。古い話題が混ざらないことと、入力キャッシュの計測を兼ねる。各ケースの「キャッシュ入力」は計測できた再利用トークン数の合計。自動キャッシュの有無は正答の合否条件には含めない。
- PR の Checks から実行の Summary を開く。先頭の表で実行分の合格率・要確認数・未実行数・API 回数・概算費用を確認できる。判定がずれたケースを先に表示し、全ケースの期待・実際の判定と費用は折りたたむ。部分的な判定違いは警告。書き込みの試行、別ボードの検証用データ、キーの欠落、通信・HTTP エラー、上限超過、合格ゼロは失敗。HTTP 429 は割り当て、400・403 はモデルへの入力と鍵の権限を確認する。生成文と送信内容、認証情報は結果に含めない。必須チェックの指定は GitHub のブランチ保護設定に従う。
- ローカルでは `app/` で `node --test tests/db/ai-eval.test.ts`、`infra/` で `node --test tests/hayate-evals.test.ts` を実行する。どちらも鍵は不要。評価対象のコードを移動したときは対象パスとテストを一緒に更新する。

### Gemini 評価の費用の読み方

- [Google のキャッシュ仕様](https://github.com/google-gemini/cookbook/blob/main/quickstarts/Caching.ipynb)では、Gemini 4 Hydrogen は4,096トークン以上の共通の先頭部分を自動で再利用できる。明示的なキャッシュ作成には対応していない。初回、入力が短い場合や間隔が空いた場合など、常に再利用できる保証はない。Summary の「会話の入力キャッシュ」には、会話の計測済み呼び出しのうち `cachedContentTokenCount` が正の回数と、そのトークン数の合計を表示する。担当振り分けと計測不能な回は除く。
- 会話と担当振り分けに分け、同じケース内の再照会も含める。費用の計測に追加の API 呼び出しは行わない。レスポンスの `usageMetadata` から、通常入力は `promptTokenCount − cachedContentTokenCount + toolUsePromptTokenCount`、キャッシュ入力は `cachedContentTokenCount`、出力は `candidatesTokenCount + thoughtsTokenCount` として計算する。それぞれのトークン数に100万トークンあたりの単価を掛けて100万で割り、合算後に米ドルで小数点以下6桁に丸める。
- [単価の定義](../app/scripts/ai-eval/cost.ts) は標準の有料テキスト料金を想定。Gemini 4 Hydrogen は2026年12月21日に [Googleの費用計算例](https://github.com/google-gemini/cookbook/blob/main/examples/Cost_Estimation_And_Health_Monitoring.ipynb) と [Models.devのGoogle向け定義](https://github.com/anomalyco/models.dev/blob/dev/providers/google/models/gemini-4-hydrogen.toml) を参照し、100万トークンあたり入力1.50米ドル、キャッシュ読み取り0.075米ドル、出力7.50米ドルで試算する。旧モデルは2026年12月20日に [Models.dev](https://github.com/anomalyco/models.dev/tree/main/providers/google/models) と [LiteLLM](https://github.com/BerriAI/litellm/blob/main/model_prices_and_context_window.json) の公開値を照合した。無料枠、契約割引、GitHub Actions の実行費用は含まない。料金やモデルが変わったら [Google の料金表](https://ai.google.dev/gemini-api/docs/pricing) と照合し、定義とテストを更新する。
- 呼び出しごとの `modelVersion` を優先し、バージョンが省略された場合はリクエストのモデル名を使う。`gemini-flash-lite-latest` が返った場合は旧モデル向けの仮定と単価を Summary に明示する。使用量が取れなかった回、単価が未登録の回は件数を示し、算出可能な分だけの合計には「一部」、全て算出不能なら「不明」と表示する。

## ローカル検証

Node.js 24、Bun 1.4.5、Pulumi CLI 3.280.0 と Cloudflare provider 6.25.0 を使う。OpenNext による設定の混入を防ぐため、`.env.local` や `.dev.vars` がないクリーンな作業ツリーを使う。次のコマンドでは本番の資格情報は不要。

```sh
bun install --frozen-lockfile
bun run lint && bun run typecheck && bun run test && bun run build
(cd app && node tests/planning-mutations.mjs)
# 対象スイートだけ素早く検証する場合（各定義は app/tests/mutations/<suite>.mjs に独立配置）
# (cd app && node tests/planning-mutations.mjs --suite <suite1>,<suite2>)
bun run --cwd mcp test:mutation && bun run --cwd infra test:mutation
node_modules/.bin/playwright install chromium webkit
bun run test:e2e
bun run test:e2e:ios
# macOS（Xcode + sudo /usr/bin/safaridriver --enable 済み）で実 MobileSafari スモークを実行する場合
# bun run test:ios:simulator
(cd app && ../node_modules/.bin/wrangler d1 migrations apply DB --local)
bun run --cwd app build:worker && bun run --cwd app test:worker
bash infra/test-preview.sh
```
