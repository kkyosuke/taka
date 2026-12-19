# ざっくり依頼の受付ランナー（既定で無効）

鷹の画面、Worker、Cron からは起動しない。サーバー側で認証済みの受付 AI を渡し、有効化を明示し、助言関数を注入した場合にだけ一件を処理できる。通常の CI では合成データと通信スタブを使う。GitHub Actions から別途、実ボードに接続せずに Gemini との疎通だけを確認できる。

## dev で Gemini の疎通を確認する

1. Cloudflare の AI Gateway で開発用 Gateway を選び、認証を有効にする。Google AI Studio へのリクエストで外部から渡す API キーを許可する。保存済みのキーや統合課金への切り替えを設定しない。ログとキャッシュをオフにする。
2. [Settings → Create token for this gateway](https://developers.cloudflare.com/ai-gateway/configuration/authentication/) から、この Gateway だけに `Individual AI Gateway Run` を付与したトークンを発行する。デプロイ用の `CLOUDFLARE_API_TOKEN` や D1・R2 の権限は使わない。
3. GitHub の Settings → Environments → dev で次の設定を確認する。リポジトリの Actions Secret に登録済みの `GEMINI_API_KEY` も利用できる。同名の環境 Secret があればそちらが優先される。

| 種別 | 名前 | 設定値 |
| --- | --- | --- |
| Variable | `CLOUDFLARE_ACCOUNT_ID` | デプロイで使っているアカウント ID |
| Variable | `CF_AI_GATEWAY_ID` | 開発用 Gateway の名前。URL は含めない |
| Variable（任意） | `GEMINI_MODEL` | 既定は `gemini-flash-lite-latest`。比較実験では利用可能なモデルの版を固定する |
| Secret | `CF_AIG_TOKEN` | 手順2で発行したトークン本体 |
| Secret | `GEMINI_API_KEY` | Google AI Studio の API キー |

4. Actions → **CI and Cloudflare** → **Run workflow** で、内容を確認したブランチを選ぶ。`target=dev`、`action=gateway-check`、`create_stack=false` で実行する。GitHub が dev の使用履歴を記録することがある。Pulumi、デプロイ、受付ランナー、担当更新は実行しない。
5. `gateway_check` の結果を確認する。送信は架空の `interface`・`c1`・実績2件の例を1回のみ。利用料金が発生し得る。推薦または見送りの所定の JSON が返った場合に成功する。設定不足なら項目名、HTTP エラーならステータスだけを表示する。401/403 は Gateway と Google の両方の認証、404 は Gateway 名とモデル、429 は利用上限を確認する。自動再試行はしない。

## 担当 AI への受け渡し

1. 人が鷹に「ざっくり依頼」を登録する。未割当の間、実行担当の巡回には出ない。
2. 受付ランナーは既存の振り分け権限を確認し、根拠が十分なら `routeIntake` で担当予定を設定する。元の依頼文、プロジェクト、未着手の状態を保つ。プロジェクトの自動分類は行わない。
3. 担当 AI は [通常のボード巡回](mcp.md#ボードを定期的に確認する) で `list_tasks(assigned_only: true)` を使い、`get_task` で内容を確認して `claim_task(task_id: id, assigned_only: true)` が成功してから作業を始める。個別の定期ジョブは作らない。人が担当を変更・解除した場合はその判断を優先する。

## 判定と送信範囲

- #64 の受付権限、同じボードの有効な候補、現行規約同意を使う。最初の受付ページから先行なし・分類できる依頼を最大3件検討し、一度の呼び出しで候補が強い依頼一件だけを照会する。
- 原文から既定のトピック（画面、検証、連携、データ、文書）をローカルで抽出。履歴は同じボード・同じプロジェクトの候補による直近120件までの完了タイトルから一致件数を集計する。プロジェクトなし同士は同じ分類なしの範囲で扱う。両方とも、原文・名前・ID・URL・添付・成果本文・返信・認証情報はモデル本文に含めない。モデルに送るのは固定ラベル、都度の匿名候補番号、件数だけ。分類外や曖昧な内容、勝者なし、2件未満では照会も予約もしない。
- 候補を名前順で打ち切らず、実行時点で有効な同じボードの AI（受付自身を除く）の完了履歴に限定して集計する。匿名化した上位5名までを照会する。モデルが選べるのは鷹が選んだ一位への同意か見送りだけ。別候補・任意の理由文は受け付けない。
- 応答後に同じ条件で再集計し、照会した候補の並びや件数が変われば見送る。依頼版、割当版、振り分け権限、同じボードの有効な候補、未着手・未割当・未中止を更新文でも検証する。履歴の再集計と更新は別のクエリで、履歴全体はロックしない。
- プロバイダーの拒否・異常・不正応答・競合では自動再試行しない。更新後に読み取り結果を取得できなかったケースもあるため、`stale_or_unavailable` のときは再実行より先に TAKA の現在の状態を確認する。

## 実運用までの残作業

1. **判定方式を決める。** 同じ合成事例で鷹の集計だけの場合と Gemini の見送り判定を加えた場合を比較する。誤割当、見送り、待ち時間、費用を記録し、効果がなければモデルを利用しない。根拠不足の依頼は人が割り当てる。
2. **利用範囲を限定する。** 対象ボードの所有者が外部送信を許可・撤回できるようにする。規約同意と受付権限だけを外部送信の許可に使わない。モデルを使う場合は下記の接続・保持条件を確認し、dev と prd の認証情報を分離する。
3. **起動と重複防止を実装する。** 疎通確認後、許可した dev のボードで受付から担当予定の設定まで手動一件を検証できるようにする。自動化する場合は依頼 ID と依頼版・割当版で重複照会を抑止し、古い見送り案件で後続が詰まらないように対象選択とページ送りを設計する。既存の受付 AI と同じ依頼を並行処理しない。担当 AI には既存の巡回を使う。
4. **段階的に有効化する。** dev の合成データで正常、見送り、権限取消、手動の担当変更、タイムアウト、429、重複実行を確認する。件数・費用の上限、個人情報を含めない監視、緊急停止と手動割当への切り戻しを確認してから、許可されたボードでの有効化を判断する。

## Gemini を使う場合の確認事項

- [Cloudflare の Google AI Studio 向け仕様](https://developers.cloudflare.com/ai-gateway/usage/providers/google-ai-studio/)に従い、`gateway.ai.cloudflare.com` の `google-ai-studio/v1beta/models/…:generateContent` に送信する。Gateway トークンは `cf-aig-authorization`、Google のキーは `x-goog-api-key` ヘッダーにだけ渡す。リダイレクトは拒否し、8秒で打ち切る。Google への直接接続や別プロバイダーへの切り替えは行わない。
- [Gateway のログ](https://developers.cloudflare.com/ai-gateway/observability/logging/)と[キャッシュ](https://developers.cloudflare.com/ai-gateway/features/caching/)の抑制ヘッダーを付ける。認証が有効なこと、ログとペイロード、Logpush・プロキシ等の別経路、プロバイダーの保持・学習設定を実環境で別途確認する。ヘッダーだけで全経路の非保持を保証しない。設定を確認できるまで、実データを送らない。
- 運用対象と利用目的に対する所有者の明示的な許可、送信の最小化を確認してから、有効化方法を別途レビューする。疎通確認のキーを Worker、Pulumi の状態、フロントエンドに渡さない。
