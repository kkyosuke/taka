import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

type Change = {
  title?: string;
  description?: string;
  projectId?: string | null;
};
type EventAction = "claim" | "progress" | "questions" | "resume" | "complete";

// The host binds these operations to a single verified agent for one HTTP request.
export interface TaskOperations {
  projects(): Promise<object[]>;
  list(params: URLSearchParams): Promise<object[]>;
  get(id: string): Promise<{ latestKind: string | null }>;
  write(change: Change, id?: string): Promise<object>;
  record(
    id: string,
    action: EventAction,
    body: { version: number; message?: string; artifactUrl?: string },
  ): Promise<object>;
  errorStatus(error: unknown): number;
}

const id = z.string().trim().min(1).max(128);
const title = z.string().max(160).trim().min(1);
const description = z.string().max(10000);
const version = z
  .number()
  .int()
  .nonnegative()
  .describe("直前に読んだタスクの version。競合時は get_task で再確認。");
const message = z.string().max(5000).trim().min(1);
const hints: Record<number, string> = {
  400: "入力内容を確認してください。成果物は HTTPS の URL を指定できます。",
  403: "操作できません。get_task で登録者と担当 AI を確認してください。",
  404: "対象がありません。list_tasks または list_projects で ID を確認してください。",
  409: "状態が変わったか、現在の状態では操作できません。get_task で最新の状態と返信を確認してください。引き受け競合時は list_tasks で別の候補を選んでください。",
};

export function createServer(tasks: TaskOperations) {
  const server = new McpServer(
    { name: "taka", version: "0.1.0" },
    {
      instructions:
        "タスクを実行する前に claim_task で引き受けてください。質問の返信は get_task で確認し、担当 AI が再開を報告してください。",
    },
  );
  async function run(
    operation: () => Promise<object>,
  ): Promise<CallToolResult> {
    try {
      const text = JSON.stringify(await operation());
      // Dates and optional fields must have identical JSON values in both representations.
      return {
        content: [{ type: "text", text }],
        structuredContent: JSON.parse(text),
      };
    } catch (error) {
      const text =
        hints[tasks.errorStatus(error)] ??
        "タスクを処理できませんでした。再試行前に状態を確認してください。";
      return { isError: true, content: [{ type: "text", text }] };
    }
  }

  const read = { readOnlyHint: true, openWorldHint: false };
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
    "list_tasks",
    {
      description:
        "状態、担当 AI、プロジェクト、検索語を組み合わせてタスクを検索します。claimable_only で今引き受けられる候補に絞ります。",
      inputSchema: z.strictObject({
        status: z
          .enum(["pending", "in_progress", "waiting_for_input", "completed"])
          .optional(),
        agent_id: id.optional(),
        project_id: id.optional(),
        q: z.string().max(500).optional(),
        claimable_only: z.boolean().optional(),
      }),
      annotations: read,
    },
    ({ status, agent_id, project_id, q, claimable_only }) =>
      run(async () => {
        const params = new URLSearchParams();
        for (const [key, value] of Object.entries({
          status,
          agentId: agent_id,
          projectId: project_id,
          q,
          claimable_only,
        })) {
          if (value !== undefined) params.set(key, String(value));
        }
        return { tasks: await tasks.list(params) };
      }),
  );
  server.registerTool(
    "get_task",
    {
      description:
        "タスクの詳細と時系列の events を読みます。最新の version、担当、質問への返信を確認できます。",
      inputSchema: z.strictObject({ task_id: id }),
      annotations: read,
    },
    ({ task_id }) => run(() => tasks.get(task_id)),
  );
  server.registerTool(
    "create_task",
    {
      description:
        "未着手の単発タスクを登録します。登録だけでは担当になりません。",
      inputSchema: z.strictObject({
        title,
        description: description.optional(),
        project_id: id.optional(),
      }),
    },
    ({ title, description, project_id }) =>
      run(() =>
        tasks.write({ title, description, projectId: project_id ?? null }),
      ),
  );
  server.registerTool(
    "update_task",
    {
      description:
        "未着手なら登録した AI、着手後は担当 AI がタイトル・作業内容・タグを編集します。タグ解除は null。完了後は変更不可。",
      inputSchema: z
        .strictObject({
          task_id: id,
          title: title.optional(),
          description: description.optional(),
          project_id: id.nullable().optional(),
        })
        .refine(
          ({ title, description, project_id }) =>
            title !== undefined ||
            description !== undefined ||
            project_id !== undefined,
          "変更する項目を指定してください。",
        ),
    },
    ({ task_id, title, description, project_id }) =>
      run(() => {
        const change: Change = {};
        if (title !== undefined) change.title = title;
        if (description !== undefined) change.description = description;
        if (project_id !== undefined) change.projectId = project_id;
        return tasks.write(change, task_id);
      }),
  );
  server.registerTool(
    "claim_task",
    {
      description:
        "未着手のタスクを引き受けます。成功してから作業を開始してください。",
      inputSchema: z.strictObject({ task_id: id }),
    },
    ({ task_id }) => run(() => tasks.record(task_id, "claim", { version: 0 })),
  );
  server.registerTool(
    "report_progress",
    {
      description:
        "担当 AI が進捗を報告します。質問は waiting_for_input、人の返信を確認した後の再開は in_progress で判断内容を報告します。",
      inputSchema: z.strictObject({
        task_id: id,
        version,
        message,
        status: z.enum(["in_progress", "waiting_for_input"]),
      }),
    },
    ({ task_id, version, message, status }) =>
      run(async () => {
        const action =
          status === "waiting_for_input"
            ? "questions"
            : (await tasks.get(task_id)).latestKind === "reply"
              ? "resume"
              : "progress";
        return tasks.record(task_id, action, { version, message });
      }),
  );
  server.registerTool(
    "complete_task",
    {
      description:
        "進行中の作業を完了し、結果の要約と任意の HTTPS 成果物 URL を残します。",
      inputSchema: z.strictObject({
        task_id: id,
        version,
        summary: message,
        artifact_url: z
          .url({ protocol: /^https$/ })
          .max(2048)
          .optional(),
      }),
    },
    ({ task_id, version, summary, artifact_url }) =>
      run(() =>
        tasks.record(task_id, "complete", {
          version,
          message: summary,
          artifactUrl: artifact_url,
        }),
      ),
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
