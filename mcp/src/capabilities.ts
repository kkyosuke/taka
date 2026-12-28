// Single source of truth for TAKA MCP Prompts and Resources metadata.
// Keep this module free of SDK/ORM/Zod dependencies so browser UI bundles stay lightweight.

export const mcpPatrolFocusValues = ["all", "replies", "assigned"] as const;
export type McpPatrolFocus = (typeof mcpPatrolFocusValues)[number];

export type McpPromptArgSpec = Readonly<{
  name: string;
  required: boolean;
  description: string;
}>;

export type McpPromptSpec = Readonly<{
  name: "taka_patrol" | "taka_morning_brief" | "taka_triage_intake" | "taka_review_ready";
  title: string;
  description: string;
  args: readonly McpPromptArgSpec[];
}>;

export type McpResourceSpec = Readonly<{
  name: "active_instructions" | "pending_actions" | "projects" | "active_schedules";
  uri: string;
  title: string;
  description: string;
  mimeType: "application/json";
}>;

export type McpResourceTemplateSpec = Readonly<{
  name: "task_detail";
  uriTemplate: "taka://tasks/{task_id}";
  title: string;
  description: string;
  mimeType: "application/json";
}>;

export const mcpPromptCatalog: readonly McpPromptSpec[] = Object.freeze([
  Object.freeze({
    name: "taka_patrol",
    title: "1回巡回（対応待ち確認）",
    description: "自分宛ての返信・引き継ぎ・一時停止解除・停滞・着手可能タスクを優先順に1回確認します。",
    args: Object.freeze([
      Object.freeze({
        name: "focus",
        required: false,
        description: "確認対象（all / replies / assigned。省略時は all）",
      }),
    ]),
  }),
  Object.freeze({
    name: "taka_morning_brief",
    title: "朝の棚卸しサマリー",
    description: "タスクを変更せず、返信待ち・期限超過・停滞・今日の定期タスクを一覧で整理します。",
    args: Object.freeze([
      Object.freeze({
        name: "project_id",
        required: false,
        description: "特定のプロジェクト ID で絞り込む場合に指定",
      }),
    ]),
  }),
  Object.freeze({
    name: "taka_triage_intake",
    title: "ざっくり依頼の振り分け確認",
    description: "未割当のざっくり依頼と過去の完了実績を照合し、根拠がある候補だけ担当予定を設定します。",
    args: Object.freeze([
      Object.freeze({
        name: "limit",
        required: false,
        description: "確認件数の目安（1〜20）",
      }),
    ]),
  }),
  Object.freeze({
    name: "taka_review_ready",
    title: "確認依頼・成果報告の整理",
    description: "対象タスクの最新状態と確認前ルールを読み、構造化レポートで確認依頼を提出する準備をします。",
    args: Object.freeze([
      Object.freeze({
        name: "task_id",
        required: true,
        description: "対象タスクの ID または #番号",
      }),
    ]),
  }),
]);

export const mcpResourceCatalog: readonly McpResourceSpec[] = Object.freeze([
  Object.freeze({
    name: "active_instructions",
    uri: "taka://instructions/active",
    title: "適用中のボード全体ルール",
    description: "現在のボード全体ルール（on_claim）と共通運用ガイドを取得します。",
    mimeType: "application/json",
  }),
  Object.freeze({
    name: "pending_actions",
    uri: "taka://pending-actions",
    title: "自分の対応待ち一覧",
    description: "自分宛ての返信待ち・引き継ぎ・停滞・着手可能タスクを優先順で取得します。",
    mimeType: "application/json",
  }),
  Object.freeze({
    name: "projects",
    uri: "taka://projects",
    title: "プロジェクト一覧",
    description: "所有および参加中の共有プロジェクト一覧と共有役割を取得します。",
    mimeType: "application/json",
  }),
  Object.freeze({
    name: "active_schedules",
    uri: "taka://schedules/active",
    title: "有効な定期予定一覧",
    description: "有効な定期予定、次回実行日時、ワークフロー構成を取得します。",
    mimeType: "application/json",
  }),
]);

export const mcpResourceTemplateCatalog: readonly McpResourceTemplateSpec[] = Object.freeze([
  Object.freeze({
    name: "task_detail",
    uriTemplate: "taka://tasks/{task_id}",
    title: "タスク詳細",
    description: "指定したタスク ID または正の整数番号の最新状態・履歴・権限情報を取得します。",
    mimeType: "application/json",
  }),
]);

export function buildMcpPromptText(
  name: McpPromptSpec["name"],
  args: Readonly<Record<string, string | undefined>> = {},
): string {
  switch (name) {
    case "taka_patrol": {
      const focus = args.focus && (mcpPatrolFocusValues as readonly string[]).includes(args.focus)
        ? args.focus
        : "all";
      const scopeLine =
        focus === "replies"
          ? "今回は自分宛ての返信（pending_reply）と引き継ぎ・一時停止解除（handoff / restarted）を優先して確認してください。"
          : focus === "assigned"
            ? "今回は自分宛ての着手可能タスク（scheduled_overdue / assigned_overdue / assigned_ready）を優先して確認してください。"
            : "優先順（pending_reply → handoff → restarted → stalled → scheduled_overdue → assigned_overdue → assigned_ready）に沿ってすべて確認してください。";
      return [
        "TAKA ボードを1回巡回してください。",
        scopeLine,
        "1. まず get_pending_actions を1回呼び、対応待ちと agent_inbox を確認する。",
        "2. 返信・引き継ぎ・一時停止解除があれば get_task で最新の events / controls と appliedInstructions を読み、二重着手せず作業を再開する。",
        "3. 新規に着手するタスクは get_task で isAssignedToMe と条件を確認したうえで claim_task（既定の assigned_only=true）に成功してから着手する。未割当タスクは人の明示依頼なしに引き受けない。",
        "4. 対象がなければ何も変更せず報告して終了し、外部ジョブや次の定期巡回は登録しない。",
      ].join("\n");
    }
    case "taka_morning_brief": {
      const projectLine = args.project_id
        ? `対象プロジェクトは project_id="${args.project_id}" に絞り込んでください。`
        : "閲覧可能な全プロジェクト（参加中の共有プロジェクトを含む）を対象にしてください。";
      return [
        "TAKA ボードの朝の棚卸しサマリーを作成してください（読み取り専用・タスクや予定の状態は変更しないこと）。",
        projectLine,
        "1. get_pending_actions と list_tasks / list_schedules を参照し、返信待ち・期限超過・停滞・今日予定の定期実行回・着手可能な自分宛てタスクを整理する。",
        "2. 人の判断が必要な項目はタスク番号・タイトル・待っている理由を先頭にまとめる。",
        "3. claim_task / report_progress / update_task などの書き込みツールは呼び出さない。",
      ].join("\n");
    }
    case "taka_triage_intake": {
      const limitLine = args.limit
        ? `今回は先頭 ${args.limit} 件を目安に確認してください。`
        : "未割当の受付依頼を先頭から確認してください。";
      return [
        "TAKA の未割当の「ざっくり依頼」を振り分け確認してください。",
        limitLine,
        "1. list_intake で未割当の受付依頼 requests と候補 candidates を取得する。",
        "2. 各依頼について list_tasks(status=\"completed\") と get_task で関連する過去実績を調査し、具体的な根拠がある候補だけ route_intake で理由付き設定する。",
        "3. 根拠が十分でない依頼は推測で割り当てず未割当のまま残し、受付依頼を自分で直接 claim_task しない。",
      ].join("\n");
    }
    case "taka_review_ready": {
      const taskId = (args.task_id ?? "").trim();
      return [
        `TAKA のタスク（task_id="${taskId}"）について確認依頼・成果報告を整理してください。`,
        "1. get_task で最新の status・version・履歴・appliedInstructions（before_review）を確認し、中止や一時停止でないことを確かめる。",
        "2. 提出すべき画像や資料があれば submit_artifact で添付し、実施内容・確認項目（checks）・成果物リンク（links）を report 形式で簡潔にまとめる。",
        "3. report_progress(status=\"waiting_for_input\", question_type=\"review\") で確認を依頼する。人に代わって承認・完了しない。",
      ].join("\n");
    }
  }
}
