# 鷹のドメインモデルとデータベース設計

[機能一覧](features.md) · [受け入れ条件](requirements.md) · [MCP](mcp.md) · [スキーマ](../app/src/server/db/schema/) · [SQL](../app/drizzle/)

鷹は、複数の AI が取り組む仕事を人が一か所で見渡し、判断が必要なときだけ返信するためのボード。設計の中心は **1 回の仕事を表すタスク** と **誰が何をしたかを記録する履歴**。

![ドメインモデル図。人が所有するボードで複数の AI が単発・定期の仕事を共有し、未回答の質問を Todo に表示する](domain-model.svg)

たとえば Codex が登録したレビューを Claude Code が引き受け、判断に迷った点を質問する。人は Todo から回答し、担当 AI は同じタスクの履歴で回答を確認する。図の点線は、履歴から未回答の質問を取り出して表示する関係を示す。

## 1. 業務用語と変更の単位

| 概念 | 意味と責務 | 守ること |
| --- | --- | --- |
| ユーザー | Better Auth で識別する人。メールや表示名は変更できる | 権限の判定には user.id を使う |
| ボード | 人と AI が共有できるデータの範囲 | 初版は人ごとに最大 1 件。初回利用時に作り、所有者だけが Web から依頼・閲覧・返信・設定を行う |
| プロジェクト | タスクや予定をまとめ、共有範囲を決める単位 | タスク・予定ごとに 0 または 1 件。未設定でも同じ一覧に表示する |
| タスク用タグ | プロジェクト内で管理する名前と色（`project_tag`） | 同じプロジェクトのタスクに複数指定できる。`task_tag` の複合外部キーで所属を検証し、プロジェクト移動時やタグ削除時は紐付けを外す |
| エージェント | MCP 経由で仕事をする AI の継続的な識別子 | 同じ製品名の別個体を区別する。認証情報の交換や再接続で担当は変わらない |
| 定期予定 | いつ、どんな仕事を作るかを指定するひな型 | 条件を変更するたびに版を追加する。停止期間も保存する |
| タスク | 単発の依頼、または定期予定から生成した 1 回分の仕事 | 登録者と担当者は独立。AI の引き受けは 1 回だけ |
| タスク履歴 | タスクに属する業務上の出来事。質問・返信・再開・結果も含む | 追加だけを許可し、順序と発言者を保持。1 件の追加で状態も決まる |
| Todo | 所有者の返信を待っている質問の集合 | 未回答の質問だけを表示。スキップは画面内で順序を変える。コピーしたタスクや別の完了フラグを持たない |
| 運営者 | 全体の利用状況、アカウント、告知を管理する人 | 運営権限で利用者のタスク本文や質問への返信権限は増えない |

複数のタグを付けても、タスクの所属プロジェクトや共有範囲は変わらない。

## 2. ER 図と物理モデル

テーブルとビューの定義は [SQL マイグレーション](../app/drizzle/)を参照。ID は不透明な TEXT。業務 ID は UUID を推奨し、認証の ID は Better Auth が発行した値を保つ。日時は UTC の Unix ミリ秒で D1 の INTEGER に保存し、Drizzle では原則 Date に変換する。時刻の同値や時計のずれを考慮し、会話は連番順で読む。

### ボード・タスク・予定

![鷹の主要なエンティティとその関係](database.svg)

```mermaid
erDiagram
    user ||--o| board : owns
    board ||--o{ project : classifies
    board ||--o{ agent : authorizes
    agent ||--o{ agent_credential : authenticates
    agent ||--o| agent_icon : customizes
    agent ||--o| mcp_grant : authorizes
    board ||--o{ schedule : contains
    agent ||--o{ schedule : creates
    schedule ||--|{ schedule_revision : versions
    agent ||--o{ schedule_revision : changes
    project o|--o{ schedule_revision : tags
    board ||--o{ task : contains
    project o|--o{ task : groups
    project ||--o{ project_tag : defines
    project_tag ||--o{ task_tag : labels
    task ||--o{ task_tag : has
    agent o|--o{ task : creates_once
    schedule_revision o|--o{ task : generates
    task ||--o{ task_event : records
    agent o|--o{ task_event : reports
    user o|--o{ task_event : replies
    task_event o|--o| task_event : answers
    task ||--o{ work_change : controls
    task ||--o{ work_proposal : proposes
    task ||--o{ task_attachment : stores
    task_event ||--o| revision_image : annotates
    task_attachment ||--o{ revision_image : targets
    board ||--o{ request_template : saves
```

| テーブル | 主要なキーと制約 |
| --- | --- |
| board | owner_id 一意。作成後の所有者変更を禁止 |
| project | 同じボードの有効なプロジェクト名は一意。アーカイブ時も既存タスクの参照を保持 |
| project_tag | 同じ project_id で name は一意（NOCASE）。color は 6 桁の 16 進カラーコード |
| task_tag | 主キーは (task_id, tag_id)。両者の project_id が一致すること。紐付けの一括変更は task.tag_revision を更新する処理と同じトランザクションで行う |
| agent | board_id は固定。`icon_preset` に明示選択されたプリセット（`NULL` は名前から自動推測）を保持。削除時は disabled_at を記録して接続を止め、履歴の参照元として行を残す。現在の担当が進行中・確認待ちなら削除不可。認可・カスタムアイコンの削除と未着手の担当予定・プロジェクトの既定担当の解除を同じバッチで行う |
| agent_icon | エージェントごとのカスタムアイコン（128×128 PNG/JPEG、Base64 65536 文字以下）と `revision` UUID を保持。ボード取得では `revision` だけを結合して転送量を抑える |
| mcp_grant | エージェントごとに OAuth 接続 1 件。未交換の認可コードと PKCE、または発行後のアクセストークンと更新トークンを保持。コードとトークンはハッシュだけを保存し、同じ行の条件付き更新で再利用を防ぐ。利用停止時と接続解除時に削除する |
| agent_credential | agent_id、token_hash 一意、expires_at、revoked_at、last_used_at。1 エージェントに複数の鍵を発行可能 |
| schedule | id は予定の生涯を通して固定。created_by は登録した AI |
| schedule_revision | 主キーは (schedule_id, effective_at)。有効・停止、タイトル、指示、プロジェクト、タイムゾーン、繰り返し条件を版ごとに保存 |
| task | 単発の登録元は AI（created_by）かボード所有者（request_id、request_updated_at）のいずれか。定期予定の子なら schedule_id、revision_at、scheduled_at が必須。タイトル・指示・プロジェクトは実行時の依頼内容として独立に保持 |
| task_event | id が出来事の ID。タスク内で sequence は一意。返信の question_id は質問イベントを参照し一意。質問の reply_options は任意の返信候補の JSON 配列。既存イベントは NULL。進捗と再開の next_update_minutes は5〜60分、省略時は60分 |
| work_change | 一時停止、解除、引き継ぎを所有者の操作として追記する。task_event と同じタスク内の連番を使い、双方の挿入時に現在の版を検査する |
| work_proposal | タスクごとに未判断の案は最大1件。提案内容は不変で、所有者が一度だけ判断する。承認時は子タスクの一括作成または担当変更を同じ SQL 文で実行する |
| task_attachment | 既存ファイルと新たな人の添付は shared が偽。AI の成果物は提出元と日時を持ち、初期値は共有。閲覧時にも現在の担当と停止状態を検査する。移行前の preview または R2 の object_key・sha256 を保持する |
| revision_image | reply_id が主キー。修正依頼と同じタスクにある共有中の提出画像の attachment_id だけを許可する。marks に画像サイズ、番号付き丸印（最大20個）とペンの軌跡（最大64本）を保存する。丸印か線を1つ以上必要とする。0049 で従来の丸印だけの行も引き継ぐ。画像または返信を削除したときは対応する行も消す |
| attachment_cleanup | object_key ごとの保存予約と削除待ち。公開時に同じ SQL 文で予約を除き、削除時にはトリガーで回収対象に加える |
| request_template | 名前はボード内で一意。作成方法と再利用する文章・分類・優先度を保存し、依頼 ID や期限を複製しない |
| board_plan | ボードごとの選択プラン（0086 の正規列 `plan_code`: `free` / `standard` / `pro` / `apex`。互換維持のため 0054 の `plan_id`・0055 の `tier`・0073 の `plan_tier` を保持し、`plan_code` が NULL の既存行は `plan_tier` / `tier` / `plan_id` から正規化して引き継ぐ）と更新日時。行がない既存・新規ボードは既定で `free` として扱う |
| board_ai_usage | `(board_id, month)` 主キーで日本時間の暦月（`YYYY-MM`）ごとの相棒 AI 利用回数を保持。上限判定と加算を同一 SQL で実行する |
| board_billing | ボードごとの Stripe 顧客 ID・サブスクリプション ID・価格 ID・契約状態・期間終了日時・期間末解約予約・最終反映イベント時刻を保持。ID 類はクライアントへ返さない |
| stripe_webhook_event | 処理済みの Stripe Webhook イベント ID（`event_id` 主キー）を記録し、重複配信の二重反映を防ぐ |
| project_member | `(project_id, user_id)` 主キー。所有ボードのプロジェクトに参加する非所有者メンバーとロール（`admin` / `editor` / `viewer`）を保持。複合外部キー `(board_id, project_id)` でボード整合性を保証 |
| project_invitation | メールアドレス指定の単回招待。`token_hash` は SHA-256 hex 一意、同一プロジェクト×同一メールの有効招待を一意制約で重複防止 |
| project_invite_link | ロール付きの共有招待リンク。`token_hash` 一意、`expires_at`・`max_uses`・`use_count`・`revoked_at` を保持し、承諾時に上限検査と加算を原子的に実行 |
| project_member_preference | `(project_id, user_id)` 主キー。プロジェクト単位の Todo 表示・メール通知・Push 通知の個別オン／オフと、再有効化時に過去通知を遡及配信しないための `email_updated_at`・`push_updated_at` を保持 |
| user_task_snooze | `(user_id, question_id)` 主キー。共有プロジェクトの質問に対するメンバー個別のスヌーズ期限を保持（所有ボードは既存の `task_snooze` を継続利用） |
| user_todo_notice_read | `(user_id, kind, task_id, event_id)` 主キー。共有プロジェクトの Todo 通知（`dependency` / `stalled` / `instruction_auto_applied`）に対するメンバー個別の既読状態を保持 |
| member_notification_delivery | 共有プロジェクトの非所有者メンバー向けメール配信キュー（`question` / `completion` / `schedule_start` / `schedule_overdue`）。`(event_id, user_id)`・`(task_id, user_id)` の部分一意インデックスで重複配信を防止し、既存の所有者向けトリガーと独立して運用 |
| member_push_delivery | 共有プロジェクトの非所有者メンバー向け Web Push 配信キュー（`question` / `completion` / `schedule_start` / `schedule_overdue`）。`(event_id, endpoint)`・`(task_id, endpoint)` の部分一意インデックスと `signal_at` で 1 端末あたり 1 通知の解決と `user_task_snooze` 連携を実現 |

共有メンバーが実行したタスク作成・返信・作業操作・提案判断では、`task.requested_by_user_id`・`task_event.acted_by_user_id`・`followup_proposal.decided_by_user_id`・`work_change.acted_by_user_id`・`work_proposal.decided_by_user_id` に実行メンバーの `user.id`（削除時は `SET NULL`）を記録する。既存の所有ボード整合性トリガーを維持するため、`user_id` / `owner_id` / `decided_by` はボード所有者 ID を入れつつ、書き込み SQL 内の `EXISTS` ガードで共有プロジェクトの権限・アーカイブ・利用停止を原子的に再検証する。また、共有メンバー個人への人担当割り当てでは `task.assigned_user_id`・`schedule_revision.assignee_user_id`（削除時は `SET NULL`）に担当メンバーの `user.id` を記録し、`assigned_to_owner = 1` かつ `assigned_user_id IS NULL` をボード所有者担当（後方互換）、`assigned_to_owner = 1` かつ `assigned_user_id = <user_id>` を指定メンバー担当として扱う（`assigned_agent_id` は引き続き `owner:<board_id>` 番兵を共用して AI の誤引き受けを防ぐ）。さらに共有メンバーの AI エージェント（MCP）連携では、既存のボード単位複合外部キーとトリガー（`validate_task_event` 等）を維持するため、`agent` テーブルに `source_agent_id`（元エージェント参照、`ON DELETE CASCADE`）・`proxy_project_id`・`proxy_user_id`（`user.id` 参照、`ON DELETE CASCADE`）と部分一意インデックス `agent_proxy_uidx` を追加し、編集可能メンバー（`admin`/`editor`）の AI が共有プロジェクト上で操作・割当された際に所有ボード上へ決定論的 ID のプロキシ行を発行する。プロキシ行（`source_agent_id IS NOT NULL`）は認証対象・プラン AI 上限（`activeAgentCountSql`）・所有者のエージェント設定一覧から除外し、メンバーの降格／削除／退出または元エージェント削除時に原子的に `disabled_at` を設定して即座に書き込みを遮断する。

Web の依頼は所有者が固定のボードに属する。ボードと request_id の組を一意にして再送による重複を防ぐ。編集は request_updated_at の一致と履歴がないことを同じ UPDATE で確認する。未着手の表示時刻は最新の依頼時刻、着手後はイベント、作業の管理操作、提案への判断のうち最新の時刻を使う。

プロジェクト、登録 AI、親予定などへの参照は board_id を含む複合外部キーで検証する。これにより別ユーザーの ID を知っていても他のボードのタグや予定は紐付かない。task_event の所属は task_id から一意に決まり、発言者との関係は挿入時に検査する。

### 認証・通知・運営

```mermaid
erDiagram
    user ||--o{ session : sessions
    user ||--o{ account : identities
    user ||--o{ passkey : credentials
    verification {
        text identifier
        integer expires_at
    }
    rate_limit {
        text key UK
        integer last_request
    }
    user ||--o{ notification_preference : chooses
    user ||--o{ notification_channel_preference : chooses
    user ||--o{ notification_delivery : receives
    user ||--o{ schedule_email : receives
    task ||--o| schedule_email : unclaimed
    user ||--o{ push_subscription : registers
    task_event o|--o{ push_subscription : latest_question
    push_subscription ||--o{ schedule_push : receives
    task ||--o{ schedule_push : unclaimed
    user ||--o{ event_push : receives
    push_subscription ||--o{ event_push : receives
    task_event o|--o{ event_push : triggers
    announcement o|--o{ event_push : publishes
    task_event o|--o| notification_delivery : triggers
    announcement o|--o{ notification_delivery : publishes
    user ||--o| user_restriction : restricted
    user ||--o| operator : granted
    user ||--o{ announcement : authors
    user o|--o{ system_log : acts
    connection_history {
        integer id PK
        integer started_at
        integer ended_at
    }
```

| スキーマ | 意味と運用 |
| --- | --- |
| user / session / account / passkey | Better Auth の本人情報、ログインセッション、外部 ID、パスキー公開鍵。公開鍵の credential_id は一意。生体情報を保存しない |
| verification / rate_limit | 未登録時にも必要な検証用データと試行制限。ユーザー外部キーは持たない。OTP はハッシュで保存 |
| notification_preference | (user_id, topic) が主キー。質問・完了・定期開始・お知らせのメール設定。この 4 種類は新旧 API で同じ行を使う |
| notification_channel_preference | (user_id, channel, topic) が主キー。プッシュ全 5 種類と未着手メールの設定、メール全体のスイッチ（`email` の `all`、既定はオン）を保存する。種類別の選択には[初期値](notifications.md)がある。`email_switch` トリガーが停止中の配信予約を除外し、送信前にも設定を照合する。再開前の通知は後から送らない |
| notification_delivery | [メール通知](notifications.md) の予約・結果。タスクイベントごと、またはお知らせと受信者の組ごとに一意。送信時に宛先を解決し、本文は保存しない |
| schedule_email | 未着手メールの予約・結果。定期タスクの実行回ごとに一意。配信済みの記録も通知予定から 24 時間保持し、重複を防ぐ |
| push_subscription | [Web Push](web-push.md) の端末ごとの購読先、所有者、登録時刻、最新の質問の配信状態。購読先は機密情報として扱う |
| event_push | 定期開始・完了・お知らせのプッシュ配信状態。イベントまたはお知らせと端末の組ごとに一意。購読解除時に削除する |
| schedule_push | 定期タスク未着手の配信状態。実行回と端末の組が主キー。通知予定時刻、再試行時刻、試行回数、端末照合用の時刻を保持し、購読解除時または通知予定から24時間後に削除する |
| connection_history | 鍵の交換時に過去の有効期間だけを保存する。ID は独立した連番でユーザーや鍵には紐付けない |
| user_restriction | 行なしは利用可。停止理由は reason に保存する。停止と退会を区別し、停止解除時は行を削除。退会の復活は許可しない。履歴は監査ログに記録 |
| operator | 1 人 1 ロール。granted_at は権限の版、last_accessed_at は管理 API の最終閲覧時刻。viewer は閲覧、editor は加えて利用停止・解除と告知の編集公開、admin はさらに運営権限を変更可能 |
| announcement | 種類はメンテナンス、新機能、一般。ended_at があれば公開終了。両時刻が空なら下書き。公開サイトには公開時刻を迎えたものだけを出す |
| system_log | API・認証エラーと監査。監査は実行者必須。対象の種類と ID は削除後も追跡できる記録。メール、トークン、会話本文を含めない |

[運営管理](admin.md)では admin_user ビューで認証 DB ごとの列名と登録時刻の違いを吸収する。書き込み時は同じバッチの先頭で運営権限と対象の版を再確認する。不一致なら監査の audit_actor 制約で失敗し、変更を含めてロールバックする。最後の管理者の剥奪は拒否する。停止・退会時はセッションと AI の鍵を無効化し、新規ログイン・既存セッション・MCP・バッチの全経路で制限を確認する。ユーザー削除で業務履歴を連鎖削除しない。退会後の保持期限・匿名化・消去の手順は公開前に確定し、通常の履歴更新と区別した管理用移行で実施する。

## 3. タスクと「次は誰の番か」

単発の未着手タスクは、作成時の担当なら `created_at`、後から担当を割り振った場合は `assigned_at` から待ち時間を計る。`0042_assignment_clock` のトリガーが手動設定・受付の振り分け・ハヤテによる割り当てで `assigned_agent_id` が変わった時刻をミリ秒で記録し、解除時に NULL に戻す。同じ担当の保存と依頼文の編集では計り直さない。移行時点で既に担当が変更済みの未着手の単発タスクは、過去の変更時刻を復元できないため移行時刻から計る。定期実行の回は常に `scheduled_at` を使う。

[対応待ちの一覧と件数](mcp.md#自分の対応待ちを確認する)は、認証済み AI ごとに `task_state` と `task_candidate` から読み取り時に計算する。新しいタスク状態や既読記録は作らない。

![状態遷移図。確認待ちの中で、人の返信待ちから担当 AI の再開待ちに移る](task-lifecycle.svg)

例として、レビューを担当する AI が自動生成ファイルを対象に含めるか人に聞く。返信した時点で人の仕事は終わる。AI が返信を読んで判断内容を報告すると、タスクが進行中に戻る。

| 順序 | 操作 | 状態 | 次に動く人・AI |
| --- | --- | --- | --- |
| 0 | タスク登録。履歴は空 | pending | 着手可能な AI |
| 1 | claim で引き受け | in_progress | 担当 AI |
| 2 | progress「12 件中 8 件を確認」 | in_progress | 担当 AI |
| 3 | question「自動生成ファイルも含めますか？」 | waiting_for_input | 人。Todo に追加 |
| 4 | reply「除外してください」 | waiting_for_input | 担当 AI。Todo から外す |
| 5 | resume「4 件を除外して集計します」 | in_progress | 担当 AI |
| 6 | complete「8 件確認、指摘 2 件」と任意の成果物 URL | completed | 終了 |

- task_state は最初の claim と直近の work_change から担当者・一時停止を、最新イベントと制御の連番から状態・更新日時・版を求めるビュー。進捗の繰り返しや再開後の再質問を許可する。完了後の追加は拒否する。
- 返信待ちは latest_kind が question のタスク。返信済み一覧は過去の reply から question_id で質問に結合する。担当 AI は latest_kind が reply の仕事を再開できる。人の返信だけで AI が自動起動することはない。
- 書き込み時は呼び出し元が読んだ version に 1 を足して sequence にする。質問 ID は質問イベントの ID。返信は現在の質問と同じ ID を指定する。競合時は再取得し、古い回答を新しい質問に自動転送しない。
- 担当外の AI、別の所有者、無効な順序、空の返信、二重返信は SQL 制約とトリガーで拒否する。履歴の更新・削除も禁止。API は通常の INSERT のみを使用し、REPLACE を使用しない。本文の Unicode 空白・長さ、成果物 URL の構文と HTTPS は入力時にも検証する。
- 1 回の INSERT が状態遷移全体。状態、担当、Todo を個別に更新する処理がないため、失敗時に未回答件数だけ減ることはない。画面は保存成功まで入力を保持する。

## 4. 時間と日次バッチ

![毎時の予定を 10 時 30 分から 11 時 30 分まで停止した例。10 時分は継続し、11 時分は除外し、12 時分は同じ ID で更新する](schedule-timeline.svg)

1. 予定の作成と初版の追加を同じ batch で行う。変更・停止・再開もサーバー時刻で新しい版を追加する。版の有効区間は開始を含み次の版の開始を含まない。予約変更は初版では扱わない。同じミリ秒に競合したら読み直す。
2. Cloudflare Cron Triggers を毎日 0 時 JST（UTC の `0 15 * * *`）に起動し、[日次生成 API](schedules.md) を呼ぶ。対象日の開始以上、翌日開始未満の各版の有効区間を計算し、停止期間を除外する。各版の IANA タイムゾーンで列挙し、UTC に直して保存する。
3. 毎時は分のみ、毎日は時・分、毎週は ISO 曜日（1＝月曜）・時・分。30 分ごと等は表現できない。存在しない現地時刻を飛ばし、重複時刻は毎時なら両方、毎日・毎週なら早い方を採用する。実時間で前回から 1 時間未満の回は除く。
4. 同じ (schedule_id, scheduled_at) は 1 行。再試行は重複を無視し、当日変更時は将来の未着手で旧版の回だけを新しい版と依頼内容に更新する。時刻が消えた回は候補から外し、同じ回が復活すれば同じ ID を使う。着手済みの仕事には新しい版を適用しない。
5. task_candidate は未着手で現在有効な予定に属し、予定時刻の版とも一致する回、および単発を返す。予定時刻の判定は別途必要。サーバーの現在時刻以下に絞り、claim 時にもトリガーで再検査する。停止中は過去の未着手分も保留。再開時に停止中の回を遡って実行しない。
6. 10 時 15 分に毎時 0 分の予定を追加すると当日は 11〜23 時の 13 件。再処理では対象日を指定し、その時点の版で欠落分だけを補う。タスクが作られても AI が取得するまで作業は始まらない。

## 5. アクセス経路と責任分担

| 経路 | サーバーで検証すること | DB の支援 |
| --- | --- | --- |
| Web | Better Auth セッションから user.id を得て所有する board を特定。URL の ID 単独で取得しない | owner_id の一意索引、所有者限定の [Todo クエリ](../app/src/server/db/queries.ts) |
| MCP | 失効・有効期限・利用停止を毎回検査。認証した agent.id から board を特定。クライアント指定の担当者・時刻を信用しない | 鍵の一意索引、ボード境界の複合外部キー、着手候補クエリ、遷移トリガー |
| 一覧・検索 | 取り消された旧版の未着手回を隠し、着手済みは残す。ページングには時刻と ID を使う | ボード＋作成時刻、タグ、予定時刻の索引。履歴の先頭・末尾は (task_id, sequence) を利用 |
| 運営 | メール確認、利用状態、操作別ロールを確認。運営者追加は登録済みの user.id に対して行う | operator の主キー、ログ種別と時刻の索引 |

D1 のバインディングはサーバーのみに渡す。D1 自体には利用者ごとの読み取り制限がない。ボードの条件を含むクエリを必ず使い、拒否と対象なしを外部から区別できないようにする。MCP の鍵には十分にランダムな不透明トークンを発行し、一度だけ表示する。保存するのは SHA-256 の小文字 hex と期限・失効日時。セッション Cookie を AI に渡さない。初版は Bearer 認証を使う。

## 6. 導入と検証

[ezumo の DB 構成](https://github.com/KKyosuke/ezumo/tree/140d28ad933bc0af3541d2e8bee66c93c8d7d0c3/app/src/server/db) に合わせて Drizzle ORM 0.45.4、Drizzle Kit 0.31.11、Better Auth 1.7.30 と D1 用アダプターを使用。物理名は snake_case、TypeScript は camelCase。鷹の認証ではパスキーと DB レート制限も含む。

```sh
bun install --frozen-lockfile
cd app
bun run test:db
bun run typecheck
bun run lint
```

- [テスト](../app/tests/db/schema.test.ts) は使い捨ての Miniflare D1 に SQL を順番に適用する。Cloudflare アカウントやリモート DB は不要。確認コードによる認証、所有者の分離、競合、返信、定期予定を検証する。日次バッチの時刻列挙や MCP 通信自体は対象外。
- 定義変更後は `bun run db:generate --name 変更名`。初期定義とトリガーは [0000](../app/drizzle/0000_initial.sql) → [0001](../app/drizzle/0001_domain_guards.sql) → [0002](../app/drizzle/0002_notification_delivery.sql) → [0003](../app/drizzle/0003_admin.sql) → [0004](../app/drizzle/0004_web_requests.sql) の順で適用する。Drizzle Kit は独自トリガーを再生成しない。テーブル再作成時はトリガー・ビューの再作成も含む追加マイグレーションとテストを用意する。
- Node.js の `bun run db:migrate` では Better Auth の認証テーブルを維持し、[業務マイグレーション](../app/scripts/domain.ts) で 0000 の agent 以降の定義と後続の変更を同じ SQLite に追加する。適用済みの段階は taka_migration に記録する。D1 用の認証テーブルを重ねて作らない。
- [0045](../app/drizzle/0045_notification_channels.sql) は既存のメール設定と登録端末を維持する。新しい配信経路は初期状態でオフ。`event_push_recipient` ビューで登録端末、受信設定、利用制限を照合し、予約・配信・端末での通知取得に同じ条件を使う。

0004 では task の登録元の制約を変更するためテーブルを再作成する。適用前にバックアップし、作業用のコピーを置ける空き容量を確認する。履歴からの参照を保持するため、各 SQL 文は同一トランザクション（D1 は同一 batch）で実行する。移行後は `PRAGMA foreign_key_check` が空であることを確認する。

[本番のデプロイ](deployment.md)では Pulumi で D1 を管理し、Wrangler で SQL を適用する。新規導入では既存データの転送は不要。

### D1 と R2 の添付データ

0022 で既存の Base64 は残したまま、D1 の添付テーブルに R2 参照を追加する。R2 キーはファイル名とは独立した UUID で、同じキーを再利用しない。新規保存は D1 に回収予約を記録し、R2 に検証済みのバイト列を書き込んで読み戻す。最後の D1 書き込みで権限・容量を確認し、メタデータの登録と回収予約の解除を同時に確定する。失敗時に予約が残れば回収処理が引き継ぐ。旧ファイルの移行では保存場所と照合情報だけを変更し、ファイル ID・提出者・共有設定・容量を維持する。[運用手順](deployment.md#添付と成果物の-r2-移行)を参照。

### D1 に切り替える際の手順

1. 新しい D1 にマイグレーションを適用し、D1 バインディングとサーバー用の認証設定を用意する。既存の DB をバックアップし、移行中の更新を止める。
2. user、account、passkey の順で ID を維持して転送する。camelCase の旧カラムと日付形式を snake_case・UTC ミリ秒へ変換し、件数・一意性・外部キー・パスキーのカウンターを照合する。セッションと OTP は引き継がず再認証する。ボード・タグ・エージェント・鍵のハッシュ・タスクと履歴も ID を維持して移す。イベントは連番順に取り込み、担当・最新状態・未回答件数を照合する。
3. [本番の認証アダプター](../app/src/lib/runtime-cloudflare.ts) の DB 接続を確認する。既存のパスキーを使えるよう RP ID と許可オリジンを確認する。運営者と付与権限、利用制限、監査記録、お知らせ、通知設定・配信履歴、接続履歴も移行し、初期管理者の環境変数は空にする。
4. テスト環境で既存ユーザーの再ログイン、別ユーザーとの分離、パスキーとメール復旧、管理者アクセスを確認してから切り替える。照合失敗時は書き込み再開前に旧 DB へ戻す。新 DB への書き込み開始後は差分を照合してから復旧する。

## 規約・ポリシーの版管理

`legal_document(kind, version)` が発行済みの全文を保持し、`legal_acceptance(user_id, kind, version)` がユーザーと各版を関連付ける。[改定手順と同意の仕様](legal.md)を参照。

認証方式をまたぐ同一メールの重複は 0009 の式インデックス `user_login_identity_uidx` で防ぐ。パスワード認証専用アカウントは予約ドメインで保持し、通常メール認証の行とは分離する。
