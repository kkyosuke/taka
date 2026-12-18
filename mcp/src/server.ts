import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { briefSchema, reportSchema, type StructuredBrief, type StructuredReport } from "./authoring.ts";
import { replyOptionsSchema } from "./reply-options.ts";
import {
  createScheduleSchema,
  updateScheduleSchema,
  type ScheduleChange,
} from "./schedules.ts";
export type { ScheduleChange };

type Change = {
  title?: string;
  description?: string;
  brief?: StructuredBrief;
  projectId?: string | null;
  priority?: "urgent" | "high" | "normal" | "low";
  dueOn?: string | null;
  parentId?: string | null;
  dependencyIds?: string[];
};
type EventAction = "claim" | "progress" | "questions" | "resume" | "complete";

// The host binds these operations to a single verified agent for one HTTP request.
export interface TaskOperations {
  hasPendingReplies(): Promise<boolean>;
  projects(): Promise<object[]>;
  saveProject(change: { name?: string; color?: string }, id?: string): Promise<object>;
  schedules(enabled?: boolean): Promise<object[]>;
  saveSchedule(change: ScheduleChange): Promise<object>;
  list(params: URLSearchParams): Promise<object[]>;
  listIntake(after?: string): Promise<object>;
  routeIntake(id: string, change: {
    agentId?: string; reason: string; assignmentVersion: number; requestVersion: number;
    projectId?: string; projectEvidenceTaskId?: string; projectConfidence?: "high";
  }): Promise<object>;
  get(id: string): Promise<{ latestKind: string | null }>;
  proposeFollowup(id: string, draft: { title: string; description: string; reason: string }): Promise<object>;
  write(change: Change, id?: string): Promise<object>;
  record(
    id: string,
    action: EventAction,
    body: {
      version: number;
      message?: string;
      report?: StructuredReport;
      replyOptions?: string[];
      artifactUrl?: string;
    },
  ): Promise<object>;
  errorStatus(error: unknown): number;
}

const id = z.string().trim().min(1).max(128);
const priority = z.enum(["urgent", "high", "normal", "low"]);
const planning = {
  priority: priority.optional(),
  due_on: z.iso
    .date()
    .nullable()
    .optional()
    .describe("日本時間の期限日 YYYY-MM-DD。null で解除"),
  parent_id: id
    .nullable()
    .optional()
    .describe("親タスク ID。null でルートへ移動"),
  dependency_ids: z
    .array(id)
    .optional()
    .describe("完了を待つ先行タスクの ID 一覧。空配列で解除"),
};
function plan(values: {
  priority?: Change["priority"];
  due_on?: string | null;
  parent_id?: string | null;
  dependency_ids?: string[];
}) {
  const change: Change = {};
  if (values.priority !== undefined) change.priority = values.priority;
  if (values.due_on !== undefined) change.dueOn = values.due_on;
  if (values.parent_id !== undefined) change.parentId = values.parent_id;
  if (values.dependency_ids !== undefined)
    change.dependencyIds = values.dependency_ids;
  return change;
}
const projectName = z.string().max(48).trim().min(1).regex(/^[^\0]+$/);
const projectColor = z.string().regex(/^#[0-9a-f]{6}$/i).describe("例: #205bda");
const title = z.string().max(160).trim().min(1);
const description = z.string().max(10000);
const version = z
  .number()
  .int()
  .nonnegative()
  .describe("直前に読んだタスクの version。競合時は get_task で再確認。");
const message = z.string().max(5000).trim().min(1);
const hints: Record<number, string> = {
  400: "入力、親・先行タスクの循環や状態を確認してください。成果物は HTTPS の URL を指定できます。",
  403: "操作できません。get_task で登録者と担当 AI を確認してください。",
  404: "対象がありません。list_tasks または list_projects で ID を確認してください。",
  409: "状態が変わったか、現在の状態では操作できません。get_task で先行・子タスクの完了と最新の状態や返信を確認してください。引き受け競合時は list_tasks で別の候補を選んでください。",
};

// The same text is available at initialization and within tool results
// because some integrations only pass the result to their execution agent.
const scheduledRunGuidance = [
  "TAKA が定期予定から各回のタスクを作りますが、AI は自動起動しません。",
  "予定時刻を迎えた回の id を claim_task で引き受け、成功した担当 AI は今回の実行回だけを処理します。",
  "同じ定期予定・リマインダー・外部ジョブを新規登録してはいけません。",
].join("");

function withScheduledRunGuidance<T extends object>(item: T) {
  return "taskOrigin" in item && item.taskOrigin === "scheduled_occurrence"
    ? { ...item, scheduledRunGuidance }
    : item;
}

export function createServer(tasks: TaskOperations) {
  const server = new McpServer(
    { name: "taka", version: "0.1.0" },
    {
      instructions: [
        "TAKA は人と AI の共有タスクボードです。人が依頼・回答・成果の確認を行い、担当 AI が引き受け・作業・進捗・成果を記録します。TAKA が接続だけで AI を起動するわけではありません。",
        "一覧を見るだけなら list_tasks を使い、状態は変えません。作業する場合は get_task で内容・状態を読み、未着手なら claim_task に成功してから作業します。",
        scheduledRunGuidance,
        "taskOrigin=scheduled_occurrence は既存の定期予定から生成された実行回です。scheduleId は元の予定、scheduledAt は実行予定時刻、id は今回のタスクです。list_tasks の claimable_only で着手できる回を探してください。",
        "定期予定を新規作成する明示的な依頼がある場合だけ、先に list_schedules で重複や停止中の予定を調べます。create_schedule が duplicate=true を返したら、既存の id を使い、新規登録・更新されたと報告しません。",
        "作業中や外部操作の直前に get_task で再確認し、cancelled なら作業を中止します。変更には直前に読んだ最新の version を使います。",
        "質問があるときや作業が終わって人に確認を依頼するときは、report_progress を status=waiting_for_input で呼び、確認待ちにします。確認依頼の message には実施内容、検証結果、成果物の URL（あれば）、確認してほしい点を記載してください。",
        "選択肢があるときは reply_options に人が選べる返信候補を添えてください。候補は下書き用です。人の返信や承認として扱わないでください。",
        "実装・テスト終了だけでは complete_task を呼ばないでください。人の返信は get_task で読み、明示的な承認がない間は完了にしないでください。人に代わって返信・承認してはいけません。",
        "次の作業を人に提案する場合は propose_followup_task を使います。提案はタスクを作らず、ボード所有者が元タスクで明示的に承認した場合だけ未着手タスクが作成されます。通常返信・成果の承認・候補選択は提案の承認ではありません。",
        "成功応答の agent_inbox.has_pending_replies が true なら、list_tasks の awaiting_agent_only で自分宛ての返信を確認し、get_task で最新の内容を読みます。",
        "返信を受けた担当 AI は report_progress を status=in_progress で呼んで再開を記録します。修正依頼なら対応して再度確認待ちにし、成果に明示的な承認があった場合だけ、再開報告後の最新の version で complete_task を呼びます。",
        "所有者から受付の振り分けを許可された AI は list_intake で未振り分けの依頼と担当候補を読みます。list_tasks で status=completed と project_id、q、agent_id を使って関連実績を調べ、必要に応じ get_task で根拠を確認し、候補に説得力のある根拠がある場合だけ route_intake に理由を記録してください。根拠がないときは未割当のまま残します。",
        "QUICK作成で quickProjectOpen が true の受付は、list_intake の既存プロジェクトに分類できます。関連する同じプロジェクトの完了タスクを確認し、強い根拠がある場合のみ route_intake に project_id、project_evidence_task_id、project_confidence=high と理由を指定します。不明なら変えず、人の分類を上書きしません。",
        "振り分けは担当予定にするだけで、自動起動・引き受け・成果承認ではありません。実行担当は list_tasks の claimable_only で発見し、claim_task 後に元の依頼を保持したまま、report_progress で具体化・実装・確認を記録します。受付や作業範囲への同意を、完成した成果の承認として使わないでください。",
        "新しい作業報告には report（例: {\"summary\":\"モバイルの表示を修正しました\",\"checks\":[\"Android で確認\"],\"links\":[{\"label\":\"差分\",\"url\":\"https://example.com/pr\"}]}）を使えます。要約120文字、確認とリンク各3件まで。補足は details に入れます。従来の文章入力と同時には指定しません。",
      ].join("\n"),
    },
  );
  async function run(
    operation: () => Promise<object>,
    kind: "task" | "schedule" | "project" | "intake" = "task",
  ): Promise<CallToolResult> {
    try {
      const result = await operation();
      // This is a read-only signal, not part of the operation. In particular,
      // never turn a committed write into a retryable failure if it is unavailable.
      let inbox: { has_pending_replies: boolean } | undefined;
      try {
        inbox = { has_pending_replies: await tasks.hasPendingReplies() };
      } catch {
        // Absence means unknown; do not return a misleading false.
      }
      const text = JSON.stringify(
        inbox ? { ...result, agent_inbox: inbox } : result,
      );
      // Dates and optional fields must have identical JSON values in both representations.
      return {
        content: [{ type: "text", text }],
        structuredContent: JSON.parse(text),
      };
    } catch (error) {
      const status = tasks.errorStatus(error);
      let text =
        hints[status] ??
        "タスクを処理できませんでした。再試行前に状態を確認してください。";
      if (kind === "schedule" && [400, 403, 404, 409].includes(status)) {
        text =
          status === 400
            ? "時刻・曜日・IANA タイムゾーン・タグを確認してください。"
            : "list_schedules で予定の ID、登録者、最新の version を確認してください。変更は登録した AI のみ可能です。タグの ID は list_projects で確認できます。";
      }
      if (kind === "intake") {
        text = {
          403: "ボード所有者が、この AI に受付依頼の振り分けを許可する必要があります。",
          404: "このボードに対象がありません。list_intake で確認してください。",
          409: "依頼、担当または権限が変わりました。list_intake で再確認してください。",
        }[status] ?? text;
      }
      if (kind === "project") {
        text = {
          400: "名前と色（#RRGGBB）を確認してください。",
          403: "ボード所有者が AI エージェント管理で、この AI にプロジェクトの作成・編集を許可する必要があります。",
          404: "対象がありません。list_projects でこのボードのプロジェクト ID を確認してください。",
          409: "同じ名前のプロジェクトがすでにあります。list_projects で確認してください。",
        }[status] ?? "プロジェクトの保存を確認できませんでした。再試行の前に list_projects で確認してください。";
      }
      return { isError: true, content: [{ type: "text", text }] };
    }
  }

  const read = {
    readOnlyHint: true,
    destructiveHint: false,
    openWorldHint: false,
  };
  const create = { ...read, readOnlyHint: false };
  const update = { ...create, destructiveHint: true };
  server.registerTool(
    "list_projects",
    {
      description:
        "このボードで使えるプロジェクトタグの ID、名前、色を取得します。",
      inputSchema: z.strictObject({}),
      annotations: read,
    },
    () => run(async () => ({ projects: await tasks.projects() })),
  );
  server.registerTool(
    "create_project",
    {
      description: "このボードに分類タグを作成します。所有者がこの AI にプロジェクトの作成・編集を許可している場合のみ。",
      annotations: create,
      inputSchema: z.strictObject({ name: projectName, color: projectColor }),
    },
    (change) => run(() => tasks.saveProject(change), "project"),
  );
  server.registerTool(
    "update_project",
    {
      description: "このボードの分類タグの名前・色を編集します。既存のタスクにも反映されます。所有者の許可が必要です。",
      annotations: update,
      inputSchema: z.strictObject({
        project_id: id,
        name: projectName.optional(),
        color: projectColor.optional(),
      }).refine(({ name, color }) => name !== undefined || color !== undefined, "変更する項目を指定してください。"),
    },
    ({ project_id, ...change }) => run(() => tasks.saveProject(change, project_id), "project"),
  );
  server.registerTool(
    "list_intake",
    {
      description: "所有者が許可した振り分け AI が、未割当の受付依頼と同じボードの有効な担当候補を読みます。次のページは nextCursor を after に指定します。",
      inputSchema: z.strictObject({ after: id.optional() }),
      annotations: read,
    },
    ({ after }) => run(() => tasks.listIntake(after), "intake"),
  );
  server.registerTool(
    "route_intake",
    {
      description: "関連する完了実績などの根拠がある場合のみ、未割当の受付依頼に担当を予約します。着手も成果の承認も行いません。",
      inputSchema: z.strictObject({
        task_id: id,
        agent_id: id.optional(),
        project_id: id.optional(),
        project_evidence_task_id: id.optional(),
        project_confidence: z.literal("high").optional(),
        assignment_version: z.number().int().nonnegative(),
        request_version: z.number().int().nonnegative(),
        reason: z.string().trim().min(1).max(1000),
      }).refine((x) => Boolean(x.agent_id || x.project_id) &&
        (x.project_id ? Boolean(x.project_evidence_task_id && x.project_confidence)
          : !x.project_evidence_task_id && !x.project_confidence),
        "担当 AI またはプロジェクトを指定してください。プロジェクトには同じ分類の関連完了タスクと高い確信が必要です。"),
      annotations: create,
    },
    ({ task_id, agent_id, project_id, project_evidence_task_id, project_confidence, assignment_version, request_version, reason }) =>
      run(() => tasks.routeIntake(task_id, {
        agentId: agent_id, assignmentVersion: assignment_version,
        requestVersion: request_version, reason,
        projectId: project_id, projectEvidenceTaskId: project_evidence_task_id, projectConfidence: project_confidence,
      }), "intake"),
  );
  server.registerTool(
    "propose_followup_task",
    {
      description: "担当中のタスクに、次のタスク案を一件提案します。タスクを作らず、元タスクの詳細で所有者の承認を待ちます。",
      annotations: create,
      inputSchema: z.strictObject({
        task_id: id,
        title,
        description: z.string().max(10000).trim().min(1),
        reason: message,
      }),
    },
    ({ task_id, ...draft }) => run(() => tasks.proposeFollowup(task_id, draft)),
  );
  server.registerTool(
    "list_tasks",
    {
      description:
        "状態、担当 AI、親タスク、優先度、プロジェクト、検索語を組み合わせてタスクを検索します。claimable_only で着手候補、awaiting_agent_only で自分宛てに人の返信が来て再開報告を待っているタスクに絞ります。taskOrigin=scheduled_occurrence は定期予定の実行回です。元の予定を登録し直さず、着手できる回の id を引き受けます。実行回の scheduledRunGuidance に手順を返します。",
      inputSchema: z.strictObject({
        status: z
          .enum([
            "pending",
            "in_progress",
            "waiting_for_input",
            "completed",
            "cancelled",
          ])
          .optional(),
        agent_id: id.optional(),
        parent_id: id.optional(),
        priority: priority.optional(),
        project_id: id.optional(),
        q: z.string().max(500).optional(),
        claimable_only: z.boolean().optional(),
        awaiting_agent_only: z.boolean().optional(),
      }),
      annotations: read,
    },
    ({
      status,
      agent_id,
      project_id,
      parent_id,
      priority,
      q,
      claimable_only,
      awaiting_agent_only,
    }) =>
      run(async () => {
        const params = new URLSearchParams();
        for (const [key, value] of Object.entries({
          status,
          agentId: agent_id,
          projectId: project_id,
          parentId: parent_id,
          priority,
          q,
          claimable_only,
          awaiting_agent_only,
        })) {
          if (value !== undefined) params.set(key, String(value));
        }
        return { tasks: (await tasks.list(params)).map(withScheduledRunGuidance) };
      }),
  );
  server.registerTool(
    "get_task",
    {
      description:
        "タスクの詳細と時系列の events を読みます。子タスクの ID、先行タスク、最新の version、担当、質問への返信を確認できます。人が選択して送信した reply イベントの reviewDecision は approve（承認）または request_changes（修正依頼）です。null は通常返信で、自由記述を構造化された判定と混同しないでください。cancelled なら作業を中止してください。taskOrigin=scheduled_occurrence は定期予定の実行回です。scheduleId は元の予定、scheduledAt はその回の予定時刻です。実行回には scheduledRunGuidance も返します。",
      inputSchema: z.strictObject({ task_id: id }),
      annotations: read,
    },
    ({ task_id }) =>
      run(async () => withScheduledRunGuidance(await tasks.get(task_id))),
  );
  server.registerTool(
    "create_task",
    {
      annotations: create,
      description:
        "未着手の単発タスクを登録します。登録だけでは担当になりません。",
      inputSchema: z.strictObject({
        title,
        ...planning,
        description: description.optional(),
        brief: briefSchema.optional(),
        project_id: id.optional(),
      }).refine((x) => x.description === undefined || x.brief === undefined, "description と brief はどちらか一方を指定してください。"),
    },
    ({ title, description, brief, project_id, ...values }) =>
      run(() =>
        tasks.write({
          title,
          ...(brief ? { brief } : { description }),
          projectId: project_id ?? null,
          ...plan(values),
        }),
      ),
  );
  server.registerTool(
    "update_task",
    {
      annotations: update,
      description:
        "未着手なら登録した AI、着手後は担当 AI がタイトル・作業内容・タグを編集します。ざっくり依頼の元のタイトル・作業内容は変更できません。優先度・期限も編集できます。親・先行タスクの変更は未着手のみ。タグ解除は null。完了・中止後は変更不可。",
      inputSchema: z
        .strictObject({
          task_id: id,
          ...planning,
          title: title.optional(),
          description: description.optional(),
        brief: briefSchema.optional(),
          project_id: id.nullable().optional(),
        })
        .refine((x) => x.description === undefined || x.brief === undefined, "description と brief はどちらか一方を指定してください。")
        .refine(
          ({ task_id: _id, ...changes }) => Object.keys(changes).length > 0,
          "変更する項目を指定してください。",
        ),
    },
    ({ task_id, title, description, brief, project_id, ...values }) =>
      run(() => {
        const change: Change = plan(values);
        if (title !== undefined) change.title = title;
        if (description !== undefined) change.description = description;
        if (brief !== undefined) change.brief = brief;
        if (project_id !== undefined) change.projectId = project_id;
        return tasks.write(change, task_id);
      }),
  );
  server.registerTool(
    "claim_task",
    {
      annotations: update,
      description:
        "未着手のタスクを引き受けます。定期予定は scheduleId ではなく、時刻を迎えた実行回の id を指定してください。成功してから作業し、定期予定やリマインダーを作り直しません。実行回には scheduledRunGuidance を返します。",
      inputSchema: z.strictObject({ task_id: id }),
    },
    ({ task_id }) =>
      run(async () =>
        withScheduledRunGuidance(await tasks.record(task_id, "claim", { version: 0 })),
      ),
  );
  server.registerTool(
    "report_progress",
    {
      annotations: update,
      description:
        "担当 AI が進捗を報告します。質問・成果の確認依頼は waiting_for_input。選択肢があるときは reply_options に人が選べる返信文を指定します。候補を回答と扱わず、人の返信を確認してから in_progress で再開を報告します。",
      inputSchema: z
        .strictObject({
          task_id: id,
          version,
          message: message.optional(),
          report: reportSchema.optional(),
          status: z.enum(["in_progress", "waiting_for_input"]),
          reply_options: replyOptionsSchema
            .optional()
            .describe(
              "waiting_for_input 専用。質問に合った人の返信候補を1〜4件、各80文字以内で指定。例「マージしました。」「修正をお願いします。」「却下しました。」",
            ),
        })
        .refine((x) => Boolean(x.message) !== Boolean(x.report), "message または report のどちらか一方を指定してください。")
        .refine(
          (input) =>
            !input.reply_options || input.status === "waiting_for_input",
          "返信候補は確認待ちのときだけ指定できます。",
        ),
    },
    ({ task_id, version, message, report, status, reply_options }) =>
      run(async () => {
        const action =
          status === "waiting_for_input"
            ? "questions"
            : (await tasks.get(task_id)).latestKind === "reply"
              ? "resume"
              : "progress";
        return tasks.record(task_id, action, {
          version,
          ...(report ? { report } : { message }),
          ...(reply_options && { replyOptions: reply_options }),
        });
      }),
  );
  server.registerTool(
    "complete_task",
    {
      annotations: update,
      description:
        "成果に対する人の明示的な承認を get_task で確認し、再開を報告した後に完了を記録します。結果の要約と任意の HTTPS 成果物 URL を残します。",
      inputSchema: z.strictObject({
        task_id: id,
        version,
        summary: message.optional(),
        report: reportSchema.optional(),
        artifact_url: z
          .url({ protocol: /^https$/ })
          .max(2048)
          .optional(),
      }).refine((x) => Boolean(x.summary) !== Boolean(x.report), "summary または report のどちらか一方を指定してください。")
        .refine((x) => !x.report || !x.artifact_url, "report を使う場合は成果物を report.links に入れてください。"),
    },
    ({ task_id, version, summary, report, artifact_url }) =>
      run(() =>
        tasks.record(task_id, "complete", {
          version,
          ...(report ? { report } : { message: summary }),
          artifactUrl: artifact_url,
        }),
      ),
  );
  server.registerTool(
    "create_schedule",
    {
      annotations: create,
      description:
        "新規登録を明示的に依頼された毎時・毎日・毎週の予定を登録します。先に list_schedules で既存予定を調べます。同じ有効な予定は duplicate=true と既存 id を返します。定期予定の実行回を処理するためには呼びません。",
      inputSchema: createScheduleSchema,
    },
    (args) => run(() => tasks.saveSchedule(args), "schedule"),
  );
  server.registerTool(
    "list_schedules",
    {
      description:
        "定期予定と次回の予定日時を取得します。enabled で有効・停止中を絞り込みます。新規登録の前にこの一覧で既存の予定を調べてください。",
      inputSchema: z.strictObject({ enabled: z.boolean().optional() }),
      annotations: read,
    },
    ({ enabled }) =>
      run(async () => ({ schedules: await tasks.schedules(enabled) }), "schedule"),
  );
  server.registerTool(
    "update_schedule",
    {
      annotations: update,
      description:
        "登録した AI が予定を変更します。enabled=false で停止、true で再開します。繰り返し条件の変更は rule 全体を指定してください。",
      inputSchema: updateScheduleSchema,
    },
    (args) => run(() => tasks.saveSchedule(args), "schedule"),
  );
  return server;
}

// JSON responses finish in the request. No session or transport is shared across agents.
export async function handleMcp(request: Request, tasks: TaskOperations) {
  const server = createServer(tasks);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
    maxRequestBodySize: 128 * 1024,
  });
  try {
    await server.connect(transport);
    const response = await transport.handleRequest(request);
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  } finally {
    await server.close();
  }
}
