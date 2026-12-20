# プッシュ通知とメール通知の設定

右上のアカウントアイコンから「個人設定 → 通知設定」を開く。「受け取る通知」の各行でプッシュとメールを選ぶ。両方オン、片方だけオン、両方オフのいずれも選択できる。変更は自動で保存され、同じアカウントの他の端末でも次に画面を開いたときに反映される。保存に失敗したときはスイッチを元に戻し、エラーを表示する。公開デモでは保存も配信もしない。

[プッシュ通知](web-push.md)は、受け取る端末ごとに「通知をオンにする」を選んで許可する。端末の登録・解除と下表の設定は独立している。メールは確認済みのアドレスに届く。移行時には以前のメール設定と端末の登録を引き継ぐ。

| 通知 | API の topic | プッシュ初期値 | メール初期値 | きっかけ |
| --- | --- | --- | --- | --- |
| 返信待ち | `question` | オン | オン | AI が質問したとき。配信までに返信した場合は取り消す |
| タスクの完了 | `completion` | オフ | オン | AI が完了を報告したとき |
| 定期タスクの開始 | `schedule_start` | オフ | オフ | AI が定期予定の子タスクを引き受けたとき |
| 定期タスクの未着手 | `schedule_overdue` | オン | オフ | 予定から 1 時間後も引き受け可能なままのとき |
| 運営からのお知らせ | `announcement` | オフ | オン | お知らせの公開時刻以降 |

## メールの内容

タスク通知はボードの所有者が対象。メールには通知の種類とタスク詳細・通知設定へのリンクを載せる。タスク名、会話、成果物の URL は含めない。未ログインの場合、同じアカウントで認証するとリンク先へ移動する。

お知らせは公開予約時点で対象のユーザーにタイトルと本文を送る。公開前の取り消しや時刻の変更に対応し、同じお知らせを再公開しても配信済みの人には再送しない。[運営管理画面](admin.md)の公開操作で配信を予約する。公開中の編集では予約を増やさず、公開終了で初回配信前の予約を取り消す。

## メールの配信経路

1. タスクのイベントまたはお知らせの公開時刻を保存すると、DB トリガーが同じトランザクションで `notification_delivery` に登録する。未着手だけは毎分の処理でプッシュと同じ条件を使い、通知時刻にメールが有効だった回を `schedule_email` に登録する。未着手の判定は通知時刻から 24 時間未満の回が対象で、同じ回は 1 通まで。既存データの移行時に過去の通知は作らない。
2. Cloudflare Cron Triggers の毎分の起動で、既存の [Worker](../cron/src/index.ts) が `POST /api/internal/notifications` を呼ぶ。日本時間 0 時の子タスク生成とは別に動く。2 つのメール配信テーブルを合わせて 1 回に最大 5 件を順に処理する。大量のお知らせを予約すると待ち時間が長くなる。
3. Web は 1 件ずつ DB で確保し、通知設定、利用停止・退会、確認済みの宛先、質問の回答状況と公開状態を再確認する。送信対象外なら `skipped` にする。メールの送信結果はタスクの状態に影響しない。
4. Web Worker が Cloudflare Email Sending の `EMAIL.send()` を呼ぶ。送信エラーは 1・2・4・8・16 分後から再試行する。最大 6 回、初回試行から 23 時間未満に制限し、上限に達した場合は `failed` にする。
5. 送信準備中に処理が止まった場合は 1 分後に再取得する。Cloudflare の送信 API に冪等キーがないため、本番では送信直前に D1 で同じ配信の再取得を期限まで止める。送信中に Worker が停止し受付結果が不明な場合は重複防止を優先し、自動再送せず期限後に `failed` にする。未送信の可能性もあるため、送信履歴を確認する。

## 開発環境で確認する

1. [Web のセットアップ](../app/README.md) に従い、`app/.env.local` に `TAKA_LOCAL_MAIL=1` と開発専用の `TAKA_CRON_SECRET`（`openssl rand -hex 32` で生成）を設定する。`app/` で `bun run db:migrate` と `bun run dev` を実行する。
2. 通知設定を確認し、[タスク管理 API の例](task-api.md) に沿って AI から質問を登録する。
3. 同じ秘密鍵を環境変数に設定した別の端末で以下を実行する。宛先やメール本文を API の引数に指定する必要はない。

```sh
curl --fail-with-body -X POST -H "Authorization: Bearer $TAKA_CRON_SECRET" \
  http://localhost:3000/api/internal/notifications
```

`app/.data/notifications/<配信ID>.json` に 1 通ずつ保存する。ログイン確認コードの `last-email.txt` とは別のファイルを使う。ローカル保存は localhost の開発時のみ。機密情報を含む可能性があるためファイルを共有しない。

## 本番設定と監視

- [本番の設定](deployment.md)で Web に Cloudflare の `EMAIL` バインディング、送信元 `TAKA_EMAIL_FROM` と HTTPS の `BETTER_AUTH_URL` を設定する。Web 側で DB のマイグレーションを適用してから [Worker の設定手順](schedules.md) に従って公開する。Cron Worker にメール送信権限は渡さない。
- 専用の `TAKA_CRON_SECRET` を Web と Worker で共有する。API は送信受付 `sent`、対象外 `skipped`、再試行待ち `retry`、打ち切り `failed` の処理件数を返す。`retry` または `failed` があれば Worker の実行履歴に失敗を記録する。次の毎分起動は継続する。
- 設定や Cloudflare Email Service の稼働状況を確認し、必要に応じて `SELECT status, count(*) FROM notification_delivery GROUP BY status;` と `SELECT status, count(*) FROM schedule_email GROUP BY status;` で滞留を確認する。`sent` は配信サービスによる受付を表す。配信結果は Cloudflare Email Service の送信履歴で確認する。
