# 個人設定の GitHub 連携

TAKA の「個人設定 → 外部連携」で、自分の GitHub アカウントを連携できます。連携すると、チャットで自分宛てのレビュー依頼を確認し、選んだ PR をタスクにできます。TAKA へのログイン方法は変わりません。

## 運用者が GitHub App を登録する

本番の `https://taka.kyosuke.dev` 用に入力したフォームです。開いた時点では登録されません。次のどちらか一方を使います。

- [自分のアカウントだけで試す](https://github.com/settings/apps/new?name=TAKA%20Reviews&url=https%3A%2F%2Ftaka.kyosuke.dev&callback_urls%5B%5D=https%3A%2F%2Ftaka.kyosuke.dev%2Fapi%2Faccount%2Fgithub%2Fcallback&public=false&request_oauth_on_install=false&webhook_active=false&pull_requests=read)　個人所有、インストール先は所有者のみ。
- [個人と所属先の Organization で使う](https://github.com/settings/apps/new?name=TAKA%20Reviews&url=https%3A%2F%2Ftaka.kyosuke.dev&callback_urls%5B%5D=https%3A%2F%2Ftaka.kyosuke.dev%2Fapi%2Faccount%2Fgithub%2Fcallback&public=true&request_oauth_on_install=false&webhook_active=false&pull_requests=read)　個人所有、インストール先は Any account。他の利用者もインストール可能になります。各組織のポリシーにより承認が必要です。

ひとつの組織内に限定する場合は、組織の Settings → Developer settings → GitHub Apps からその組織を所有者にして、インストール先を所有者のみにします。所有者とインストール先は別々に決められます。

1. GitHub App name を確認します。`TAKA Reviews` が使用済みなら別名を選びます。
2. Homepage URL は TAKA のオリジン、Callback URL は同じオリジンの `/api/account/github/callback` です。開発環境と本番環境には別々の App を使います。手元で試す場合の例は `http://localhost:3000/api/account/github/callback` です。
3. **Expire user authorization tokens** を有効にします。**Request user authorization (OAuth) during installation**、Device Flow、Webhook はオフにします。認証は TAKA から開始します。
4. Repository permissions の **Pull requests** を **Read-only** にし、自動で付く Metadata の読み取り以外は追加しません。組織やアカウントへの追加権限、書き込み権限、アプリの秘密鍵は不要です。
5. インストール可能な範囲を確認して **Create GitHub App** を押します。

## TAKA に設定する

GitHub Actions の対象 [Environment](deployment.md) に以下の3項目を登録し、通常の手順で DB の `0050_github_connection.sql` と Web Worker を反映します。ローカルでは `app/.env.local` を使います。

| 登録先 | 名前 | 値 |
| --- | --- | --- |
| Variables | `TAKA_GITHUB_CLIENT_ID` | GitHub App の General にある Client ID。数値の App ID とは別です |
| Variables | `TAKA_GITHUB_APP_SLUG` | `https://github.com/apps/<slug>` の末尾 |
| Secrets | `TAKA_GITHUB_CLIENT_SECRET` | Generate a new client secret で発行した値 |

Client secret をチャット、Git、登録リンクに含めないでください。3項目とも空の場合、「追加」には「現在、連携できるサービスはありません。」と表示されます。設定を外した場合、既に追加済みの GitHub は「準備中」になり、一覧からの削除や連携解除は引き続き可能です。一部のみ設定された環境へのデプロイはエラーになります。

## 本人が連携する

1. TAKA の「個人設定 → 外部連携」で「追加」を押し、GitHub を選びます。選択は本人の一覧に保存されます。追加済みの場合は GitHub の行を押します。
2. 詳細モーダルで「GitHubと連携」を押します。GitHub のアカウントと要求権限を確認して認可します。
3. 「GitHub Appをインストール」から個人または組織を選び、必要なリポジトリに絞ります。組織管理者の承認を待つ場合があります。既にインストール済みならこの操作は不要です。
4. TAKA に戻って「更新」を押します。本人がアクセスできるインストール先の先頭100件と、App のリポジトリ選択範囲を表示します。個別のリポジトリへのアクセスには本人の権限も必要です。
5. 「自分宛てのレビュー依頼」は、ブラウザで GitHub にログイン中のアカウントに直接レビュー依頼が来た未完了の PR を表示します。チームへの依頼は含みません。GitHub 側の検索なので、App のインストール先以外の結果も含みます。

未連携なら詳細の「一覧から削除」で取り消せます。連携後は「連携を解除」でサービスを一覧から外し、TAKA に保存した ID と認証情報を削除します。処理中の認証も無効にします。GitHub 側の認可は [Authorized GitHub Apps](https://github.com/settings/apps/authorizations) で取り消せます。アンインストールはインストール先の管理者が別途行います。別のアカウントへ切り替えるには、解除してから連携し直します。

## チャットでレビュー依頼をタスクにする

1. 「ハヤテに聞く」で「レビュー待ちのPRを見せて」と送ります。連携したアカウントに直接レビューを依頼されたオープン中の PR が更新順に並びます。チーム宛ての依頼は含みません。
2. PR 名を押すと GitHub で開きます。タスクにしたい行の「タスク化」を押すか、「2番目をタスクにして」のように一覧の表示順を伝えます。
3. タイトル・概要・プロジェクトを確認し、「タスクを作成」で確定します。選択中のプロジェクトがあればそこに登録します。一覧の「作成済み」からタスクを開けます。連携を解除しても作成したタスクは残ります。

チャットは GitHub App と本人の権限で読める PR が対象です。非公開リポジトリが見つからないときは、インストール先のリポジトリ選択と Organization の承認を確認してください。「外部連携」の GitHub 検索リンクとはアカウントや検索範囲が異なることがあります。GitHub 側で認可を取り消した場合は、外部連携で再認証してください。

一覧取得では本文・差分・コメントを読みません。モデルに返す会話履歴には件数を残し、PR 名や URL は含めません。確定したタイトルとリンクは、ほかのタスクと同じ閲覧・検索の対象になります。作成時の AI への自動振り分けは行いません。

## 認証情報の取り扱い

TAKA へのログインと規約への同意を確認し、認証を開始したセッションでのみ10分以内に一度だけコールバックを受け付けます。ユーザーのアクセストークンと更新用トークンは暗号化して保存します。`BETTER_AUTH_SECRET`、Client ID、オリジンを変更すると再認証が必要です。Client secret の更新時は GitHub で新しい値を発行し、対象環境への反映後に旧値を無効化してください。

参考　[登録用 URL の仕様](https://docs.github.com/en/apps/sharing-github-apps/registering-a-github-app-using-url-parameters) ・ [ユーザー認可](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app)
