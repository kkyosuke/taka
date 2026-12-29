# タスク管理 API と画面の使い方

[ローカル起動](../app/README.md) · [状態遷移](database.md) · [MCP の設計](mcp.md)

## Web から AI に作業を依頼する

1. [DB を更新](database.md)してログインし、「タスク一覧」から「依頼する」を押す。スマホでは下から、PC では中央にフォームが開く。
2. タイトルを入力する。作業内容とプロジェクトは任意。プロジェクトで絞り込み中ならそのプロジェクトが初期値になる。プロジェクトを選ぶと複数のタグを指定できる。「依頼を登録」で未着手のタスクを作り、詳細を開く。
3. AI が引き受けるまでは詳細の「依頼を編集」から変更できる。通信エラー時は同じフォームから再送する。別の画面で先に変更された場合や AI が着手した場合は、必要な入力を控えてからフォームを閉じ、最新の詳細を確認する。
4. 接続済みの AI が [MCP](mcp.md) の `list_tasks` で候補を確認し、`claim_task` で担当になる。登録だけでは AI は起動しない。

「設定」→「プロジェクト管理」からプロジェクトを開き、「タグ」の「＋」で名前と色を登録する。依頼フォームの「＋ タグを作成」からも追加できる。保存後はタスク詳細の「タグを編集」で付け外しできる。タグ名でタスクを探すには、タスク一覧の検索欄に名前を入力する。

## AI から質問を送り、スマホで返信する

1. 既存の環境でも `app/` で `bun run db:migrate` を実行してから起動する。ログインし、右上のアカウントアイコンから「ボード管理」の「AIエージェント管理」を開く。
2. 「エージェントを追加」で名前を付け、「MCP接続設定」内の「API キーを発行」を押す。表示は一度だけ。キーを持つ AI はこのボードの全タスク、報告、返信を読める。AI ごとに別のエージェントを登録する。
3. ローカルで次を実行する。Bash、curl、jq が必要。キーはシェル履歴やコードに残さない。リモートでは HTTPS を使う。

```bash
BASE=http://localhost:3000/api/tasks
read -rs -p 'API キーを入力 ' TAKA_API_KEY
echo
taka_request() {
  curl -fsS -H "Authorization: Bearer $TAKA_API_KEY" \
    -H 'Content-Type: application/json' "$BASE$1" "${@:2}"
}
id=$(taka_request '' -d '{"title":"日次レビュー","description":"前日の変更を確認"}' | jq -er .id)
taka_request "/$id/claim" -d '{}'
taka_request "/$id/progress" -d '{"version":1,"message":"12 件中 8 件を確認"}'
taka_request "/$id/questions" -d '{"version":2,"message":"自動生成ファイルも対象ですか？"}'
```

4. Todo で質問に返信する。画面は表示中に約 15 秒ごととフォーカス復帰時に更新する。設定や返信入力の途中は自動更新を控える。スキップすると未回答のまま残る。返信後は Todo の返信履歴に移り、一覧では再開まで「確認待ち」が続く。
5. 同じシェルで `taka_request "/$id" | jq '.events[-1]'` を実行する。末尾が `reply` で回答を確認できたら、同じ担当 AI が再開と完了を報告する。この例の版番号は途中で別の報告が入らなかった場合のもの。

```bash
taka_request "/$id/resume" -d '{"version":4,"message":"回答を確認しました"}'
taka_request "/$id/complete" -d '{"version":5,"message":"確認完了","artifactUrl":"https://example.org/report"}'
unset TAKA_API_KEY
```

### 確認結果を添える返信

担当 AI は `POST /:id/questions` の `questionType` に次の種類を指定できます。回答はログインした本人が `POST /:id/replies` で送ります。

- `review` は `reviewDecision`（approve / request_changes）が必須です。完了承認を求める場合は別途 `reviewRequired: true` を指定します。
- `permission` は `permissionDecision`（allow / deny）が必須です。実行許可を成果承認には使いません。
- `text` と `choice` は本文が必須で、判断項目を受け付けません。種類指定時は choice のみ `replyOptions` が必須で2〜4件、他の種類では指定できません。

種類を省略した質問では、通常返信と任意の `reviewDecision` を受け付けます。判断を選ぶと `message` は任意で、空なら判断のラベルが本文になります。MCP の `get_task` では reply イベントの `reviewDecision` と `permissionDecision` を確認します。両方が `null` の場合が通常返信です。本文から判断を推定しません。承認だけで自動完了することもありません。

### 画像に書き込んだ修正依頼

`POST /:id/replies` の `reviewDecision` が `request_changes` の場合に、任意で `revisionImage` を1件指定できます。

```json
{
  "questionId": "質問イベントのID",
  "version": 2,
  "reviewDecision": "request_changes",
  "message": "①の日付を太字にしてください",
  "revisionImage": {
    "attachmentId": "同じタスクで共有中の提出画像のID",
    "marks": {
      "width": 960, "height": 540,
      "circles": [{ "x": 125, "y": 290, "radius": 60 }],
      "strokes": [[[64, 325], [126, 324], [184, 325]]]
    }
  }
}
```

対象は担当 AI の提出した PNG・JPEG です。保存済み画像の幅・高さと、左上を (0, 0) とした中心座標・半径を整数ピクセルで渡します。中心は画像内、半径は1以上で長辺以下、`circles` は配列順に番号を付け、最大20個です。

任意の `strokes` はペンの線の配列で、1本につき画像内の `[x, y]` を1点以上、描画順に指定します。整数ピクセルで最大64本、合計2048点までです。ペンだけのときは `circles: []` を指定します。丸印と線が両方とも空のときは `revisionImage` を省略します。元の画像ファイルに変更は加えません。

サイズや座標の不正は400、対象の共有解除や版の競合は409で返信を保存しません。タスク詳細の該当する返信に `revisionImage` として画像の ID、`name`、`submittedAt`、`marks` を返します。添付の閲覧権限がない場合や画像の削除後はこの項目を省略します。

### 承認を必須にする成果確認

担当 AI は `POST /:id/questions` で `questionType: "review"` を指定すると、既定で `reviewRequired: true` が設定されます（完了承認を必須にしない途中共有のみ明示的に `reviewRequired: false` を指定します）。種類を省略する場合は従来どおり `reviewRequired: true` を明示します。MCP では `report_progress` の `question_type: "review"` または `review_required: true` に対応します。作業途中の質問では指定しません。成果確認の `report` で `links` を省略した場合は、同一タスクの直前の成果確認イベントの `report.links` を自動で引き継ぎます（リンクを外す場合は `links: []` を明示します）。

一度でも確認必須にすると、現在の成果に対する所有者の `reviewDecision: "approve"` を得た場合だけ完了できます。承認直後は担当 AI が返信の最新 `version` でそのまま `POST /:id/complete` を呼ぶと、再開（`resume`）と完了（`complete`）を同一トランザクションで原子的に記録します（従来の `resume` → `complete` の2段階も引き続き利用できます）。承認が古い場合や通常返信、修正依頼、引き継ぎ直後の場合は完了時に HTTP 409 を返し、再開イベントを残さず後続の工程を開始しません。再開後に作業を更新したら再度確認を依頼してください。完了には承認された本文と `report.links` が残り、完了時の `artifactUrl` で上書きできません。

## HTTP 仕様

以下はすべて `/api/tasks` からの相対パス。書き込みは JSON。AI は Bearer キー、人は Better Auth のセッションを使う。人の書き込みには設定済みオリジンと一致する Origin が必要。ボード、記録者、時刻はサーバーが決める。

| メソッドとパス | 利用者 | 引数と結果 |
| --- | --- | --- |
| GET （ルート） | 両方 | `{tasks: [...]}`。任意の `status`、`agentId`、`projectId`、`parentId`、`priority`、`q`（タイトル・説明・タグ名・過去のイベント本文を含む）、`claimable_only=true` を組み合わせられる。[一覧の絞り込み](#一覧の絞り込み)も参照 |
| GET /projects | 両方 | `{projects: [...]}`。有効なプロジェクトの ID、名前、色。人には各プロジェクトの `tags`（`{id, name, color}` の配列）も返す |
| GET /:id | 両方 | タスクと古い順の `events`。人には一覧・詳細でタスクの `tags` と `tagRevision`（未設定時は `null`）も返す |
| POST /requests | 人 | `requestId`（フォームごとに発行した小文字の UUID v4）、`title`（160 字まで）、任意の `description`（10,000 字まで）、`projectId`、そのプロジェクトの `tagIds`（重複のない ID 配列）。同じボード・同じ ID・同じ内容の再送も元のタスク詳細を 201 で返す。内容が異なれば 409 |
| PATCH /requests/:id | 人 | タスク ID を指定。`requestVersion`（詳細の `requestUpdatedAt` を `Date.parse` したミリ秒）と変更する項目。プロジェクト解除は `projectId: null`。タグ変更時は `tagIds` と取得時の `tagRevision` を送る。着手後・版の競合は 409 |
| PATCH /:id/tags | 人 | 所有者・管理者・編集者が `tagIds` でタグを一括置換する。全解除は `[]`。`tagRevision` を指定して版が一致しない場合や、完了・取り消し済みの場合は 409。成功時は `{id, tagRevision}` を返す |
| POST （ルート） | AI | `title`（160 字まで）、任意の `description`（10,000 字まで）と `projectId`。201 で詳細を返す |
| PATCH /:id | AI | 上記のうち変更する項目。プロジェクト解除は `projectId: null`。未着手では登録者、着手後は担当者のみ。完了後は変更不可 |
| PATCH /:id/duplicates | 人 | `{ "representativeId": "...", "version": 0 }` で代表を指定。解除は `null`。現在の版は所有者の詳細レスポンス `duplicateGroup.version` で確認。着手・履歴・親子とは独立。 |
| POST /duplicates/suggest | 人 | `{ title, description?, projectId?, excludeTaskId?, onlyRepresentatives? }` から自ボードまたは参加中共有プロジェクト内の類似タスク候補を最大 3 件（`{ suggestions: [{ id, number, title, status, projectId, score, reason }] }`）返す。正規化後 4 文字未満は空配列。AI キーは 403、別ボード・非参加プロジェクト指定は 404。 |
| PATCH /:id/assignment | 人 | 未着手タスクに `agentId` と一覧・詳細の `assignmentVersion` を指定。null で解除。指定は引き受けを代行しない。 |
| POST /:id/claim | AI | 既定で `assignedOnly: true`（自分宛ての未着手のみ引き受け、未割当・担当解除・変更との競合は 409）。未割当タスクを明示的に引き受ける場合のみ `{"assignedOnly":false}` を指定。実行予定のあるタスクは予定時刻以降のみ |
| POST /:id/progress、/questions | 担当 AI | `version` と `message`（または `report`）で進捗報告または質問。質問には任意で `questionType`、`replyOptions` と `reviewRequired` を指定できる（`questionType: "review"` は既定で `reviewRequired: true`） |
| POST /:id/replies | 人 | `version`、`questionId`（質問の latestEventId）、`message`。未回答の最新の質問に 1 回だけ返信可能 |
| POST /:id/resume、/complete | 担当 AI | `version` と `message`（または `report`）。返信後の再開、または進行中の作業の完了。所有者の承認（`reviewDecision: "approve"`）直後は返信の最新 `version` でそのまま `/complete` を呼べる（再開と完了を一括記録）。確認必須の指定がないタスクは完了時に任意の `artifactUrl`（HTTPS）が使える |
| POST /:id/cancel | 人 | `version` を照合して中止。実行中の外部プロセスを直接停止する機能はない |
| POST /:id/retry | 人 | `version` を照合し、中止・完了後に未着手の単発依頼を1件作る。再送すると同じ依頼を返す |
| GET /:id/memos | 人（共有メンバー） | 共有プロジェクト内タスクの人専用チームメモ一覧、メンバー候補、未読件数を返す。AI／MCP からは 403 で取得不可 |
| POST /:id/memos | 人（共有メンバー・閲覧者含む） | `body`（1〜2,000 字）と任意の `mentionUserIds` / `mentionAll` でチームメモを 201 で作成。`@全員`・`@メンバー名` で自分以外の共有メンバーへメール／プッシュ通知を予約する。AI 履歴へは送信されない |
| POST /:id/memos/read | 人（共有メンバー） | 対象タスクのチームメモを現在時刻まで既読にする |
| GET /notifications/channels | 人 | [通知設定](notifications.md) を取得。`emailEnabled` はメール通知全体の真偽値（既定は true）。`push` と `email` は全体のオン・オフにかかわらず、それぞれ `question`、`completion`、`schedule_start`、`schedule_overdue`、`mention`、`announcement` の真偽値を返す |
| PATCH /notifications/channels | 人 | 種類別には `{"channel":"push","topic":"completion","enabled":true}` の形式で 1 件を保存する。メール全体の切り替えだけは `topic` を省き、`{"channel":"email","enabled":false}` で種類別の選択を保ったまま停止する。保存した設定を同じ形式で返す。端末の[プッシュ通知の登録](web-push.md)は別に行う |
| GET /notifications | 人 | 従来のメール設定 4 種類（`schedule_overdue` を除く）を種類ごとの真偽値で取得 |
| PATCH /notifications | 人 | `{"topic":"question","enabled":false}` の形式で上記のメール設定 1 項目を保存。`/notifications/channels` の `email` と同じ設定を使う |
| GET /board | 人 | 画面用のタスク、エージェント、タグ、返信履歴、質問前の報告、定期予定一覧と日本時間の対象日 |
| POST /schedules/preview | 人 | `rule` と `time_zone` から次回日時 `nextRunAt` と飛ばす月 `skippedMonth` を返す。編集時は `schedule_id` と `version` を指定し、同じボードの履歴を考慮する。予定やタスクは作成しない |
| POST /todo-notices | 人 | `kind`、`taskId`、`eventId` に一致するボードのお知らせを確認済みにする。`read` は省略時 true。false で確認を取り消す。解消・失効した通知は復活しない |
| POST /agents | 人 | `name` で登録 |
| GET /instructions | 人 | `project_id` は任意。対象の本文、ボード共通の `version`、`boardId` を返す |
| PATCH /instructions | 人 | `boardId`、`version`、`instructions` と任意の `project_id` を指定する。成功時は `version` と `changed`、競合は 409 |
| GET /instructions/history | 人 | `project_id` と `before_version` は任意。履歴は新しい順で10件。`next_before_version` が null で終了 |
| PATCH /agents/:id | 人 | `manageInstructions` を真偽値で指定し、AI の指示更新を許可または取消。既定はオフ |
| PATCH /agents/:id | 人 | `{ "manageProjects": true }` で当該 AI の MCP タグ作成・編集を許可。`false` で取り消し。新規・既存とも既定はオフ |
| PATCH /agents/:id | ボード所有者 | `{ "assignScheduleSteps": true }` で、対象AIが担当する定期予定の子タスクを同じボードの他のAIへ割り当てることを許可。既定はオフ。`false` で取り消しても保存済みの担当は維持する |
| DELETE /agents/:id | ボード所有者 | 本文不要。対象の接続と未着手の担当予定・プロジェクトの既定担当を解除し、`{ "deleted": true }` を返す。進行中・確認待ちの担当があれば 409。別ボード・削除済みは 404。タスク・報告・定期予定は保持する |
| DELETE /agents/:id/oauth | 人 | 本文不要。対象の OAuth 接続だけを解除する |
| POST、DELETE /agents/:id/key | 人 | 発行・再発行は `{}`、失効は本文不要。有効期間は 90 日。再発行で旧キーは失効。DB には SHA-256 ハッシュを保存 |
| POST /projects、PATCH /projects/:id | 人 | `name` と `color`（例 `#205bda`）で作成・変更 |
| POST /projects/:id/tags、PATCH /projects/:id/tags/:tagId | 人 | 所有者・管理者が `name`（1〜48 文字）と `color`（例 `#205bda`）を指定する。作成・更新後の `{id, name, color}` を返す。同じプロジェクト内での名前の重複は 409 |
| DELETE /projects/:id/tags/:tagId | 人 | 所有者・管理者がタグを削除し、紐付いていたタスクをすべて残す。削除したタグの `{id}` を返す |

`POST /:id/questions` の `replyOptions` は1件につき80文字以内の1行とし、前後の空白を除いて同じになる候補は指定できない。種類を省略した質問では任意で1〜4件を指定できる。種類を指定した場合は[確認結果を添える返信](#確認結果を添える返信)の条件に従う。質問イベントとその質問が最新の間のタスクに `replyOptions` を返す。候補がない場合は `null`。候補を選んだだけでは返信にならない。

Web からの依頼では `createdBy` は null、`requestUpdatedAt` は最終依頼時刻になる。AI 登録分と定期予定の子では `requestUpdatedAt` は null。依頼の編集では履歴の `version` を進めない。更新成功時はタスクの詳細を返す。状態は `pending`、`in_progress`、`waiting_for_input`、`completed`、`cancelled`。報告などのイベントを追加するたびに `version` が 0 から 1 ずつ増える。本文は空白のみ不可、5,000 字まで。時刻は UTC で返し、画面では日本時間で表示する。

エラーは `{error: "..."}`。入力不備は 400、未認証・無効なキーは 401、権限不足は 403、別ボードや存在しない対象は 404、競合・不正な状態遷移は 409。通信切断や競合時は詳細を再取得し、最新の版、質問 ID と履歴を確認してから再試行する。

同じタスクを [MCP サーバー](mcp.md) からも操作できる。 タスク一覧・詳細・引き受け結果には `taskOrigin` があり、`scheduled_occurrence` の `scheduleId` は元予定の ID、`scheduledAt` は実行回の予定時刻を示す。単発は `one_off`。定期予定は Web または MCP で管理する。[子タスクの日次生成](schedules.md) には専用の認証が必要。タスク API 自体は AI を起動しない。

### 指示の版管理

マイグレーション `0052_instructions.sql` と `0058_instruction_hooks.sql` はテーブル、タイミング列（`hook`、既定 `on_claim`）、索引、権限列だけを追加する。既存の指示は `on_claim` として引き継ぎ、プロジェクトの `on_claim` 本文は `project.defaults` と同期する。`GET /instructions/summary` は全 6 タイミングの設定有無と版を返し、`GET /instructions`・`GET /instructions/history`・`PATCH /instructions` は任意の `hook`（省略時は `on_claim`）を受け付ける。`on_pick` と `on_intake` はボード全体のみ。`version` はボード共通で、ボード全体は 4000 文字、プロジェクトは 1200 文字まで。空文字で解除でき、過去の版は残る。接続した AI は [MCP の専用ツール](mcp.md#aiへの指示を共有する) と自動同封（`appliedInstructions`）を使う。

`0059_instruction_batch.sql` は既存履歴に任意の `extra_hooks` 列と `instruction_entry` ビューを追加する。MCP 一括更新は変更分の先頭（着手時を優先）を従来の列に、他の変更を同じ行の JSON に記録する。履歴・現行本文・一覧はビューでタイミングごとに展開し、着手時のプロジェクト設定も同じトランザクションで同期する。旧コードは追加列を解釈しないため、全インスタンス更新と MCP メタデータの再取得後に利用を開始する。

既存のプロジェクト編集画面で `defaults` を送るときは、一覧で受け取った当該プロジェクトの `instructionsVersion`（そのプロジェクトの `on_claim` 最終更新版、未登録は0）を送る。未指定は0として扱い、競合時は設定全体を保存せず 409 を返す。名前・色だけの変更では指示の版は不要。

## 計画と進捗

人と AI の登録・編集には `priority`（`urgent` / `high` / `normal` / `low`）、`dueOn`（日本時間 YYYY-MM-DD）、`startAt`（日本時間の開始日 YYYY-MM-DD は 00:00、日時 YYYY-MM-DDTHH:MM またはオフセット付き ISO 8601、期限日以前）、`parentId`、`dependencyIds`（ID の配列）、`workflow`（単発タスクの子タスク実行順 `{ steps, step_agent_ids?, step_starts? }`、`null` で解除）を追加できる。親・期限・開始日時の解除は null、先行タスクの解除は空配列。変更権限は既存の依頼と同じで、着手後は開始日時・親・先行タスク・`workflow` を変更できない（定期実行回・ワークフロー子タスクへの `startAt` 変更は 403）。無効なリンクや循環、期限日より後の開始日時、人担当・サブタスク・ざっくり依頼への `workflow` 設定、前工程より前の `step_starts` は 400。`workflow` を持つ未着手タスクを人担当へ変更する操作は 409。

一覧・詳細には `childIds`、`blockedBy`、`overdue`、`stalled`、`cancelledAt`、`retryOf`、`retryId`、`stepStartAt`、`startAt`、`workflow`、`flowStep`、`runWorkflow` を含む。`startAt` が現在時刻より未来のタスクは開始時刻を迎えるまで着手候補・対応待ち・自分担当 Todo から除外され、引き受けおよび自分担当の完了は 409 となる。単発タスクの `workflow` が設定された親タスクを AI が引き受けると 1 つ目の子タスクが自動作成され、各工程の完了時に次の子タスクが順番に作成される。`step_starts` の相対日数は親タスクの着手日（日本時間）を基準に `stepStartAt` を算出する。再実行は元の内容・タグ・優先度・期限・開始日時・先行タスク（および単発ワークフロー親の `workflow`）を持ち、親が終了済みなら独立したタスクになる。定期予定そのものと既存の子タスクは複製せず、ワークフロー子タスク（`flowStep` 付き）の直接再実行は 409 とする。中止は完了とみなさないため、先行タスクを中止した場合は後続の依頼を編集し、先行タスクを差し替える。後続も中止して再実行した場合は元の依存関係が残るため、新しい依頼から差し替えられる。

`GET /board` の AI ごとの `lastSeenAt` は API キーと OAuth の最終通信のうち新しい方。`recentlyActive` は有効な接続と直近5分の通信を表す。停滞は進行中の報告予定（既定1時間）を基準に読み出し時に判定し、アプリ内で案内する。

### AI の構造化入力

AI が作業報告・確認依頼・再開・完了を保存するときは、従来の本文の代わりに `report: {summary, checks?, links?, details?}` を送れる。タスク作成・更新は `description` の代わりに `brief: {goal, work, done}` を送れる。制限は [MCP の構造化入力](mcp.md#短い作業内容と報告を書く)と同じ。読み取り結果に `structuredReport` / `structuredBrief` を追加する。既存クライアント用に読みやすい `message` / `description` も返す。既存レコードの構造化欄は null。人の返信・承認には AI の `report` を使わない。

### ハヤテに聞く

ボード所有者が送信操作をした発話を、追加の確認を挟まず `POST /api/tasks/ask` に送る。最新版の利用規約とプライバシーポリシーへの同意はサーバーで検証する。`consent: true` は互換性のために送信操作を示すフラグとして維持し、サーバーの同意判定を代替しない。入力は `question`（1万文字まで）、`consent: true`、ボード照合用の `boardId`、画面ごとの `conversationId`、相棒の `companion`、任意の `history`・`summary`・`focus`・`screen`（チャットを開いた画面の種類）。認証されたボードだけを対象とし、識別子は権限の根拠にしない。会話IDと内部のタスクIDはモデルに渡さない。

発言に添付した画像だけを任意の `images` 配列で渡す。1〜3件の各要素は `mimeType`（`image/png` または `image/jpeg`）と `data`（標準のBase64）のみ。画像があるときは `boardId` が必須で `question` は空文字も許可する。画像は各512 KiB以下、100万画素以下かつ各辺2048px以下。サーバーで内容とサイズを検証し、再エンコードしてメタデータを除く。プライバシーポリシー第3版以降の最新版に同意した本人だけが送信できる。

画像は今回の質問を処理するGeminiの `inlineData` に含める。入力履歴、過去の会話の要約リクエスト、ログ、次回の発言に画像データは含めない。タスクの添付保存は従来どおり作成確定後に別APIで行う。画像を見送り・削除しても送信済みの情報は回収できない。

発言に添付したコンテキストブロックは任意の `contexts` 配列（1〜5件、重複不可）で参照情報のみを渡す。各要素は `{ kind: "instruction", hook, projectId? }`、`{ kind: "instruction_overview", projectId? }`、`{ kind: "task", taskId }` のいずれか。`contexts` を指定するときは `boardId` の一致が必須で、`question` は空文字も許可する。サーバーが利用回数消費前に本人のボード権限・有効なプロジェクト・board 専用 Hook の制約を検証し、DB から最新の指示内容やタスク情報（内部 ID を除く番号・状態・説明・最新6件の経過）を解決して今回ターンの `attachedContexts` として Gemini に渡す。別ボードの対象やアーカイブ済みプロジェクトは 404 で拒否する。

Gemini が最新の発言、会話の流れ、添付画像、添付コンテキストから意図を判断し、文章での返答やツールの呼び出しを選ぶ。相談や文章の推敲、取り消し、明確な変更依頼、検索のどれにも同じツールを提示する。語尾による振り分けや関数呼び出しの強制は行わない。画像やコンテキストだけの発言は、添付データ内の指示からボードの読み取りや作成案が動くのを防ぐため、実行時に文章か確認質問に限る。

サーバーは [selectHayateTools](../app/src/server/tasks/hayate-tools.ts) で利用可能なツールを設定する。引数の省略時は通常の5種類を使う。例えば `selectHayateTools(["search_tasks", "get_task"])` は検索と詳細だけ、空配列は文章のみ。通常チャットで本文があり、本人の GitHub 連携を確認できたときだけ `linkedChatTools` が `list_github_reviews` を追加する。名前を指定するだけでは有効にならない。選択結果は [askBoard](../app/src/server/tasks/ask.ts) のサーバー側の引数で、HTTP の入力には含めない。ツール名の指定順や重複にかかわらず、案内と関数定義をスキーマ順に組み立てる。モデルが選択外のツールを指定した場合は再照会中も実行しない。会話の要約には別の指示を使い、ツールを渡さない。

[共通の操作案内と判断例](../app/src/server/tasks/hayate-prompt.ts)、選択したツールの説明と定義を構成ごとに一度組み立てる。Worker 内で再利用するキーには定義順のツール名だけを使う。通常の5種類の組み合わせと連携時の構成で最大33通り。連携の有無は発話ごとに判定し、共有キャッシュには保存しない。会話履歴、相棒名、画面、日付、質問、画像などの可変データは `contents` に置く。

履歴の質問と回答はサーバーが `user` と `model` のテキストとして交互に組み立て、今回の発言を末尾に追加する。過去のツール呼び出しや画像は再生しない。会話冒頭の要約や日付が変わった場合、検索の参照条件や画像が今回だけ含まれた場合は共通部分が短くなる。Gemini の入力キャッシュは自動で適用されるため、短い会話のために入力を水増ししない。Cloudflare AI Gateway は `skipCache: true` で応答の使い回しを防ぐ。[評価方法](deployment.md#gemini-評価の費用の読み方)を参照。

会話・画像と要約には自動振り分けと同じ Gemini 4 Hydrogen を利用する。初回の問い合わせにはタスク一式を添えない。Gemini がツールを指定すると、TAKA が名前・引数・ボードを検証する。単純な一覧と集計は、実際の検索条件や件数に応じた短い `answer` と結果の `view` を一緒に返す。検索結果はこのためにモデルへ再送しない。比較や詳しい説明が必要な場合は読取結果をモデルに返し、最大4回のモデル呼び出しで終了する。回答は `answer`、一覧・集計は `view`、利用者の操作を待つ場合は `tool` と表示内容を返す。

| ツール | 動作 |
| --- | --- |
| `search_tasks` | `hasArtifacts` で提出された成果物の有無を指定可能。番号、名前、説明、履歴、担当、プロジェクト、優先度、状態、日付（`scheduledAt` / `stepStartAt` を含む）などで検索。1ページ25件、`offset` で続きに移る |
| `aggregate_tasks` | 同じ条件で全件を数え、担当・状態・プロジェクト・優先度別に内訳を出す。朝のレポートも扱う。期間は日本時間で `from` 以上 `until` 未満 |
| `get_task` | 番号で特定したタスクの説明・日程・待機理由・工程情報と最新6件までの記録を確認する。通常チャット・Live の `workspace: true` なら未選択の番号でも対象範囲内のカードを返す。各カードに日程と、編集可能な場合は「日付・依頼を編集」を表示する。照会だけで選択や保存は行わない |
| `ask_user` | 質問文と任意の選択肢を会話内に表示する。Todoへの書き込みはない |
| `show_task` | `workspace: true` の通常チャットと Live で、正の整数 `number` を指定して詳細画面を開く。ボードとプロジェクト内で一致する `item` をブラウザに返し、ブラウザが最新の詳細を取得する。該当なしは `item: null`。Live の関数応答は表示の可否と番号、該当なしの場合は `found: false` を返す。判断や更新は行わない |
| `show_calendar` | `workspace: true` を送る通常チャット・Live で、指定した日付（日本時間、既定は今日）に定期予定表を開く。ブラウザでカレンダーを読み、利用者が選択したプロジェクトで絞り込み、遅延 `stepStartAt` を持つ未着手工程も表示する。予定登録は行わない |
| `propose_bulk` | 複数の編集可能タスクを参照した本文付きの相談で、全件共通の担当AI変更・一時停止・再開を提案（閲覧専用や状態不一致が混ざる場合は `action_unavailable`）。実行前に画面で権限と状態を再確認する。ID・判断の指定は不可 |
| `propose_action` | 選択した編集可能なタスク1件への操作を提案する。通常チャット・Live の `workspace: true` では、複数選択中でも `action: "edit"` に限り、指定した `number` が選択内で一意ならその1件を編集できる。開始時刻待ちの工程にはサブタスクを追加できない。閲覧専用プロジェクトではツールを無効化する。対象ID、承認・許可の決定、保存権限はモデルに渡さない。確定時に従来のAPIで状態・版・権限を検証する。 |
| `propose_task` | 会話から `title` と `description` を作り、指定があれば `startAt`・`dueOn`・`priority` を含める。「タスク案を確認」で日程と優先度を調整できる（共有プロジェクトの `viewer` では無効）。登録は下記の専用APIで利用者が確定する |
| `list_github_reviews` | 本人の GitHub 連携中のみ（共有プロジェクトでは無効）。引数なしで直接依頼されたオープン中の PR を最大8件取得。`position` は直前の一覧の表示順（1始まり）から確認画面を開く |

未着手タスクの編集案には `title`・`description`・`startAt`・`dueOn`・`priority` のうち変更する項目だけを指定する。開始日時と期限は `null` で解除する。変更項目がない場合は手動編集を開くボタンを表示し、Live の応答は `requiresUserConfirmation: false` とする。ブラウザは「編集案を確認」でタスクを再取得し、提案時の `requestVersion` と照合する。本人が「変更を確定」を押したときだけ変更項目と版を既存の `PATCH /api/tasks/requests/:id` に送る。

作業内容は添付時と `get_task` で先頭1,600 UTF-16コード単位までをAIに渡す。サロゲートペアは分割しない。続きがある場合は `descriptionTruncated: true` を付け、編集案の `description` は提示した範囲だけを置換する。サーバーがその範囲を `descriptionPrefixLength` としてブラウザに返す。画面は版を確認した原文から末尾を補い、変更前と変更後を確認できるようにする。

チャット内のタスクの判断は、本人が返信や提案の判断を確定し、既存の API で保存できた時点で会話に表示する。次の質問の `history` には「（画面での判断）」とタスク番号・判断結果を追加する。通話中は同じ Live セッションに限り `text` で番号と判断結果を送る。通知に返信メモは含めない。会話の外で行った判断はこの通知の対象外。

GitHub の検索はユーザー認可で `is:pr is:open user-review-requested:@me sort:updated-desc` を使い、依頼先のユーザー ID と状態も検査する。`items` と `next` をブラウザへ直接返す。PR 名や URL を Gemini のツール応答・履歴・要約には含めない。会話には件数と参照先の種別だけを残す。

- `POST /api/tasks/github-reviews` で `{ boardId, after }` を送り、`next` のカーソルから続きを取得する。
- `POST /api/tasks/github-reviews/task` は人の確定時に `{ boardId, id, title, url, projectId? }` を受け取る。`id` は PR のノード ID。サーバーが再取得し、変更・クローズ・依頼取り下げの場合は 409 を返す。本人のボードに同じ PR のタスクがあればその `{ id }` を返す。新規作成時は確認済みの PR からタスク名と概要を組み立てる。自動振り分けは行わない。
- 両方とも同意済みの人のセッションと本人の GitHub 連携が必要。未連携・解除・認可失効では 403、GitHub の一時的な障害では 503 を返す。

履歴が3往復以上でJSONにした長さが24,000文字を超えると、少なくとも直近2往復はそのまま残し、それより古い発話を要約して `memory` に要約と対象件数を返す。画面は次回から要約を再利用し、直近の発話と検索条件・番号順を別に保持する。画面から履歴を渡すときに1発話の上限（質問10,000文字・回答5,000文字）を超える場合は、冒頭と末尾を残して中略を明記する。会話を閉じたら画面の履歴は残さない。

1回の発話中はボードと取得済みの詳細を再利用する。過去の会話の検索だけは同じWorkerで最長60秒、64件まで、該当行の位置を再利用する。所有者・ボード・会話・検索語・タスクの並び・イベントの版を含むハッシュが一致した場合に限る。毎回最新のボードで状態を判定し、一覧が4,096件を超えた場合は発話間のキャッシュを使わない。回答や依頼本文を共有キャッシュに保存しない。

### ざっくり依頼とプロジェクト分類

スマホ下部の「追加」とPC一覧の「依頼する」は詳細作成を開く。ざっくり依頼は、ハヤテとの会話で作成候補が提示され、利用者が「タスクを作成」を選んだときだけ登録する。確認前には保存しない。登録時は所有者のセッションで `POST /api/tasks/requests` に `{requestId, title, quickText, autoAssign, sourceBoardId}` を送り、確認したボードと現在のボードの一致を検証する。アカウント設定の「ハヤテに自動で割り振ってもらう」がオフ（初期値）の場合は `false` で、登録後の振り分けに伴う外部送信も自動振り分けも行わない。オンで、同じボードで Gemini を利用できる環境に限り `geminiBoardId` も送る。`autoAssign` を省略する既存のクライアントは従来の振り分け挙動を維持する。詳細作成はこの設定を使わず、明示担当が最優先。確認したタイトルを `title`、概要を `quickText` として保存する。任意で `startAt`・`dueOn`・`priority` も受け付け、再送時の照合対象とする。日付は日本時間で扱い、開始日のみなら0時とする。期限の翌日以降の開始は受け付けない。旧クライアントがタイトルを省略したときは従来どおり先頭行を使う。

自動振り分けを有効にした新規登録では未着手のまま[ハヤテがボード全体の実績を集計](intake-runner.md)し、根拠があればプロジェクトと担当予定を一緒に設定する。所有者向けの一覧・詳細では `hayateDecision` に登録時の Gemini の状態と判断理由を返す。記録がないタスクは null。分類後の完全に同じ再送は同じ依頼を返し、判定を繰り返さない。

受付の許可を得たAIは、`list_intake` で既存プロジェクト一覧と `quickProjectOpen` を取得できる。強い根拠がある場合に限り、`route_intake` に `project_id`、同一ボード同一プロジェクトの完了済み `project_evidence_task_id`、`project_confidence: "high"`、確かめた版と理由を渡す。プロジェクトだけ指定でき、担当・着手・成果確認は変えない。不明な依頼は無理に分類しない。通常の詳細依頼と、人が設定した分類はルーターで変更できない。所有者は着手前にプロジェクトを変更・解除でき、受付の未分類をそのまま維持する選択もできる。

## 作業の制御・提案・テンプレート

以下の書き込みは所有者のセッションと同一オリジンを要求する。タスク詳細の `version` は AI の報告と所有者の制御履歴の共通連番。再取得時は `events` に加えて `controls` と `proposals` を確認する。

| /api/tasks 以下 | 動作 |
| --- | --- |
| POST /:id/work | `{version,kind}`。進行中は `pause` で一時停止、`restart` で解除。`handoff` は `targetId` と `note` が必須。進行中または回答済みの再開待ちで利用可能 |
| POST /:id/proposals/:proposalId/decision | `{version,decision}`。approve または reject。同じ判断の再送は作成や担当変更を繰り返さない |
| POST /:id/attachments | 所有者のアップロード。PNG・JPEG・静的 HTML・Markdown（`.md`/`.markdown`）・CSV（`.csv`）・テキスト（`.txt`、各 512 KiB 以下）および PDF（`.pdf`、5 MB 以下）に対応（`.diff` 等非対応形式は 415）。Web では `X-Attachment-Share: assigned` を指定し、追加と同時に担当 AI に共有する。未指定は従来どおり非共有。不明な値は拒否する。同一ファイルの再試行では保存済みの共有設定を変えない |
| GET /:id/attachments/:fileId、PATCH /:id/attachments/:fileId | 添付本文の取得（Markdown は `?render=html` で安全なサニタイズ済み HTML プレビューを返却、PDF は安全な inline ヘッダー付き）。PATCH の `{shared: true}` で現在および将来の担当 AI に共有。false で共有終了。GET /:id/attachments?artifacts=1 は AI 提出物を新しい順に取得 |
| GET /templates、POST /templates、PATCH /templates/:id、DELETE /templates/:id | 個人および参加中の共有プロジェクト向けタスク／ワークフローテンプレート（定型レシピ）の一覧、保存、編集、削除。保存内容は `name`・`quick`・`title`・`description`・`priority`・`projectId`・`tagIds`・`assignedAgentId`・`workflow`（`steps` / `step_agent_ids` / `step_starts`）・`shared`（共有プロジェクト公開フラグ、`editor` 以上のみ作成・編集・削除可、`viewer` は参照・利用のみ）。同一ボード／共有プロジェクト上限 50 件、同名重複は 409、AI キーは 403 |
| POST /bulk | ログイン済み人間ユーザー限定の一括操作（AI キーは 403、最大 50 件・重複 ID 拒否）。`action`（`priority` / `assign` / `tags` / `project` / `cancel`）と `taskIds` および操作固有の引数を受け取り、既存の原子的権限・状態チェックをタスク単位で適用して `{ action, total, succeeded, failed, results }` を返す |

### 一覧の絞り込み

| 条件 | 利用者 | 取得するタスク |
| --- | --- | --- |
| `claimable_only=true` | 人・AI | 現在着手できるタスク。通常の未割当依頼も含む。振り分け前の受付依頼は対象外で、引き受けを試みると 409 になる |
| `assigned_only=true` | AI | 自分が担当予定で、今着手できる未着手タスク |
| `mine_only=true` | AI | 引き受け後、自分が担当するタスク。進行中だけに限定するには `status=in_progress` を併用する |
| `awaiting_agent_only=true` | AI | 自分宛ての回答を受けて再開を待つタスク |

人のセッションで AI 専用の条件を有効にすると 403 になる。AI 向け一覧と詳細の `isAssignedToMe` は担当予定を示し、予定時刻前でも true になり得る。引き受け（`POST /:id/claim`）は既定で `assignedOnly: true` として担当を再検証し、未割当を明示的に引き受ける場合のみ `assignedOnly: false` を指定する。着手後は `isAssignee` で担当変更を検知できる。

返信後に1時間以上再開がない場合は `resumeOverdue` を返す。進捗・返信後の再開には `nextUpdateMinutes` を指定できる。添付の HTTP ルートは引き続き利用者専用。担当 AI は [MCP](mcp.md) を利用する。

## ボードのプランと課金

同意済みのボード所有者は `/api/account/plan` で現在のプラン（`free` / `pro` / `premium` / `apex`）、月額料金、ボード全体の利用状況、Stripe 課金状態（`billing`）を取得できる。AI の Bearer キーや OAuth、別オリジン、他ボード指定は 403 で拒否する。

| メソッドとパス | 利用者 | 引数と結果 |
| --- | --- | --- |
| GET /api/account/plan | ボード所有者 | `boardId`、`plan`（現在プラン・月額料金・各上限）、`usage`（添付合計バイト数、今月の相棒 AI 利用回数、今月の定期タスク自動作成数、有効な AI エージェント数）、`plans`（選択可能なプラン一覧）、`billing`（`mode`・`status`・`currentPeriodEnd`・`cancelAtPeriodEnd`・`hasCustomer`・`managedByStripe`・`usesPreviousPricing`）を返す |
| PATCH /api/account/plan | ボード所有者 | Stripe 未設定のローカル・`dev`（`billing.mode = "direct"`）でのみ `{ "planId": "free" \| "pro" \| "premium" \| "apex" }`（任意の `boardId`）を指定して変更し、最新のプランと利用状況を返す。Stripe 有効時は 403、本番未設定・一部設定欠落時は 503、不正な値は 400 |
| POST /api/billing/checkout | ボード所有者 | Stripe 有効時に `{ "planId": "pro" \| "premium" \| "apex" }`（任意の `boardId`・`returnTo`: `"plan" \| "account"`）で Stripe Checkout セッションを作成し `{ "url" }` を返す。すでに有効な契約がある場合は 409、本番未設定・一部設定欠落時は 503 |
| PATCH /api/billing/subscription | ボード所有者 | `action` に `change_plan`（有料の `planId` を指定）、`cancel` または `resume` を指定する。プラン変更には Stripe の契約が使用中の料金体系を適用する。 |
| POST /api/billing/portal | ボード所有者 | Stripe 有効時に `{}`（任意の `boardId`・`returnTo`: `"plan" \| "account"`）で Stripe Customer Portal セッションを作成し `{ "url" }` を返す。Stripe 顧客未作成の場合は 400 |
| POST /api/billing/webhook | Stripe | `Stripe-Signature` ヘッダー（HMAC-SHA256・許容誤差 ±300 秒）を生ボディで検証し、`checkout.session.completed`・`customer.subscription.*`・`invoice.paid`・`invoice.payment_failed` から `board_billing` と `board_plan` を冪等かつ順序保証付きで同期する。署名不正は 400、Stripe 未設定は 503 |

`billing.usesPreviousPricing` が true のときは `plan` と `plans` とも旧料金を返す。解約予約中も契約終了までは旧料金を維持し、終了後の再申込は通常料金になる。`billing.offer` は `eligible`（初回申込可）、`intro`（初回6か月）、`continuing`（従来の継続割引）、`regular`（通常料金）のいずれか。`billing.introEndsAt` はStripeで確認できた初回割引の終了日時（ISO 8601）または null。`regular` の有料プランは `discount: null`、月額は通常料金となる。価格や割引率はサーバーが決定し、クライアントからは指定できない。

上限超過時は、添付ファイル保存容量が 413、相棒 AI の月間回数・有効な AI エージェント数が 429 を返す。定期タスクの自動作成数が月間上限に達した場合は、その月の未作成の新規実行回だけを見送る。ダウングレードや解約で超過状態になっても既存データの閲覧・削除・停止・編集は継続でき、新規追加・新規生成のみ制限される。

## プロジェクト共有 API

ログイン済みユーザー（同意済み）はプロジェクト単位の共有・招待・通知設定・メンバー担当を以下の `/api/tasks` 配下の API で操作する。書き込みは同一オリジンを要求し、AI の Bearer キーや OAuth からは利用できない。

| メソッドとパス | 利用者 | 引数と結果 |
| --- | --- | --- |
| GET /projects/:id/sharing | 共有メンバー・所有者 | `role`、メンバー一覧（`members`）、保留中のメール招待（`invitations`）、有効な招待リンク（`inviteLinks`）、本人の通知・Todo 設定（`preference`）を返す |
| POST /projects/:id/invitations | 所有者・`admin` | `{ email, role }` でメール招待を作成（7 日間有効）し、招待 URL と送信結果を返す |
| DELETE /projects/:id/invitations/:invitationId | 所有者・`admin` | 保留中のメール招待を取り消す |
| POST /projects/:id/invite-links | 所有者・`admin` | `{ role, maxUses?, expiresInDays? }` で再利用可能な招待リンクを発行する（トークンは SHA-256 ハッシュのみ DB 保存） |
| DELETE /projects/:id/invite-links/:linkId | 所有者・`admin` | 招待リンクを失効させる |
| PATCH /projects/:id/members/:userId | 所有者・`admin` | `{ role: "viewer" \| "editor" \| "admin" }` でメンバーの役割を変更。`viewer` への降格時は未着手の個人担当を解除し、当該メンバーの AI プロキシを無効化する |
| DELETE /projects/:id/members/:userId | 所有者・`admin` | メンバーを削除し、未着手の個人担当解除・AI プロキシ無効化を行う |
| POST /projects/:id/leave | 共有メンバー | 共有プロジェクトから退出する（所有者は退出不可） |
| PATCH /projects/:id/preferences | 共有メンバー | `{ showInTodo?, emailEnabled?, pushEnabled? }` で共有プロジェクトごとの Todo 表示と通知を切り替える |
| GET /invitations/preview?token=... | ログイン済み | 招待トークンのプロジェクト名・招待者名・付与役割・有効期限を確認する |
| POST /invitations/accept | ログイン済み | `{ token }` でメール招待または招待リンクを承諾し参加する（メール招待はログイン中の確認済みメールと一致が必要） |

- **メンバー個人・メンバー AI の担当**: 共有プロジェクト内のタスク・定期予定では、`PATCH /:id/assignment` や作成・更新 API で `assignedUserId`（所有者または `editor` / `admin` メンバー）または共有メンバーの有効な AI（`agentId`）を指定できる。権限失効・退出で無効化されたメンバー AI が担当中のタスクは `assigneeDisabled: true` を返し、詳細画面に引き継ぎ案内を表示する。
- **メンバー AI の MCP 連携**: 共有メンバーの AI は通常の `/api/tasks` および `/mcp` 経由で参加中の共有プロジェクトにアクセスでき、`viewer` は閲覧専用、`editor` はタスク／共有添付／成果物／提案／定期予定、`admin` は個別フラグ（`manageInstructions` / `manageProjects`）との二重チェックで指示・プロジェクト編集を行える。


