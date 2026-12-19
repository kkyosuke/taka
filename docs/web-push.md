# Web Push

通知設定で端末ごとにオンにする。iOS / iPadOS 16.4以降ではホーム画面に追加してそこから起動する。対象は Apple、Google FCM、Mozilla のプッシュ配信。通知にはタスクの本文や名前を含めない。購読先URLは機密情報として扱い、ログに出さない。解除、ログアウト、配信先の失効で登録を削除する。

運用者は環境ごとに P-256 の秘密鍵を JWK 形式で用意して GitHub Environment secret の TAKA_VAPID_JWK に保存する。例として次の出力を秘密管理ツールに直接渡す。リポジトリやログには残さない。

```sh
node -e 'process.stdout.write(JSON.stringify(require("node:crypto").generateKeyPairSync("ec",{namedCurve:"prime256v1"}).privateKey.export({format:"jwk"})))'
```

未設定時は無効。鍵を交換するときは端末の購読を解除して再登録する。最大5端末。メールとは独立して既存の通知Cronで処理し、端末につき最新の質問を1件にまとめる。配信前に回答済み・中止・利用停止・規約未同意を除外する。最新の質問が解決済みなら以前の質問についても通知しない。ネットワーク障害・429・5xxでは最大2回再試行する。通知の到達や即時性は保証しない。
