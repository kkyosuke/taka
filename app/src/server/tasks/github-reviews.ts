import { randomUUID } from "node:crypto";
import { and, eq, exists, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { TaskDatabase } from "../db/queries.ts";
import { board, project } from "../db/schema/board.ts";
import { githubConnection } from "../db/schema/github.ts";
import { userRestriction } from "../db/schema/operations.ts";
import { task } from "../db/schema/task.ts";
import { githubConfig, githubRead, Reconnect } from "../integrations/github.ts";
import type { Actor } from "./identity.ts";
import { bad, forbidden, TaskError, type Input } from "./validation.ts";

// Only these two fixed queries ever leave the server. Never request bodies, patches or comments.
const fields = `id number title state repository { nameWithOwner }
  reviewRequests(first: 100) { nodes { requestedReviewer { ... on User { databaseId } } } }`;
const search = `query ReviewInbox($after: String) {
  search(type: ISSUE, query: "is:pr is:open user-review-requested:@me sort:updated-desc", first: 8, after: $after) {
    pageInfo { endCursor hasNextPage }
    nodes { ... on PullRequest { ${fields} } }
  }
}`;
const refresh = `query ReviewByID($id: ID!) {
  node(id: $id) { ... on PullRequest { ${fields} } }
}`;

const nodeId = z.string().min(1).max(180);
const pull = z.object({
  id: nodeId, number: z.number().int().positive(), title: z.string().min(1).max(2048),
  state: z.string(),
  repository: z.object({ nameWithOwner: z.string().regex(/^[\w-]+\/[\w.-]+$/) }),
  reviewRequests: z.object({ nodes: z.array(z.object({
    requestedReviewer: z.object({ databaseId: z.number().nullish() }).nullable(),
  })) }),
});
const cursor = z.string().min(1).max(1024);
const page = z.object({
  search: z.object({
    nodes: z.array(pull.nullable()).max(8),
    pageInfo: z.object({ endCursor: cursor.nullable(), hasNextPage: z.boolean() }),
  }),
});
const requestKey = (id: string) => "github-pr:" + id;

function review(pr: z.infer<typeof pull> | null, account: number) {
  if (!pr || pr.state !== "OPEN" || !pr.reviewRequests.nodes.some(r => r.requestedReviewer?.databaseId === account))
    return;
  const repo = pr.repository.nameWithOwner;
  if ([".", ".."].includes(repo.split("/")[1])) return;
  const title = pr.title.replace(/\s+/gu, " ").trim();
  if (!title || title.includes("\0")) return;
  const url = `https://github.com/${repo}/pull/${pr.number}`;
  const label = `${repo}#${pr.number}`;
  return {
    id: pr.id, label, url, title,
    taskTitle: ("PRレビュー　" + title).slice(0, 160).replace(/[\uD800-\uDBFF]$/, "").trimEnd(),
    description: `${label} をレビューする。\n${url}`,
  };
}

export type GithubSource = { config: ReturnType<typeof githubConfig>; send?: typeof fetch };
export function githubSource(): GithubSource { return { config: githubConfig() }; }

async function read(db: TaskDatabase, actor: Actor, source: GithubSource, query: string, variables: object) {
  if (!actor.userId || !source.config) forbidden();
  try {
    const result = await githubRead(db, source.config, actor.userId, source.send ?? fetch, { query, variables });
    if (result.data?.errors?.length || !result.data?.data) throw Error();
    return { ...result, data: result.data.data };
  } catch (error) {
    if (error instanceof Reconnect) throw new TaskError(403, "外部連携でGitHubとの連携を確認してください。");
    throw new TaskError(503, "GitHubに接続できませんでした。時間をおいて再度お試しください。");
  }
}

export async function githubReviews(
  db: TaskDatabase, actor: Actor, source: GithubSource, after: string | null = null,
) {
  const { data, githubId } = await read(db, actor, source, search, { after });
  const response = page.safeParse(data);
  if (!response.success) throw new TaskError(503, "GitHubからレビュー依頼を取得できませんでした。");
  const { nodes, pageInfo } = response.data.search;
  const pending = nodes.flatMap(node => review(node, githubId) ?? []);
  const created = pending.length ? await db.select({ taskId: task.id, key: task.requestId }).from(task)
    .where(and(eq(task.boardId, actor.boardId), inArray(task.requestId, pending.map(item => requestKey(item.id))))) : [];
  return {
    items: pending.map(item => ({ ...item, taskId: created.find(row => row.key === requestKey(item.id))?.taskId })),
    next: pageInfo.hasNextPage ? pageInfo.endCursor : null,
  };
}

const more = z.strictObject({ boardId: z.string(), after: cursor });
const confirm = z.strictObject({
  boardId: z.string(), projectId: z.string().trim().min(1).max(128).optional(),
  id: nodeId, title: z.string().max(2048), url: z.string().max(512),
});

// Only a human confirmation may reach this handler. No model-supplied task or assignee.
export async function reviewAction(
  db: TaskDatabase, actor: Actor, input: Input, action?: string, source = githubSource(),
) {
  if (!actor.userId || input.boardId !== actor.boardId) forbidden();
  if (!action) {
    const params = more.safeParse(input);
    if (!params.success) bad();
    return githubReviews(db, actor, source, params.data.after);
  }
  const params = confirm.safeParse(input);
  if (action !== "task" || !params.success) bad();
  const { id, title, url, projectId } = params.data;
  const { data, githubId, current } = await read(db, actor, source, refresh, { id });
  const result = z.object({ node: pull.nullable() }).safeParse(data);
  const item = result.success && review(result.data.node, githubId);
  if (!item || id !== item.id || title !== item.title || url !== item.url)
    throw new TaskError(409, "レビュー依頼が変わりました。もう一度一覧を取得してください。");

  const scope = db.select({ id: board.id }).from(board)
    .innerJoin(githubConnection, eq(githubConnection.userId, board.ownerId))
    .leftJoin(userRestriction, eq(userRestriction.userId, board.ownerId))
    .where(and(eq(board.id, actor.boardId), eq(board.ownerId, actor.userId), current,
      isNull(userRestriction.userId), projectId ? inArray(board.id,
        db.select({ boardId: project.boardId }).from(project).where(and(eq(project.id, projectId), isNull(project.archivedAt)))
      ) : undefined));
  if (!(await scope).length) forbidden();
  const requestId = requestKey(id);
  const now = new Date();
  // The non-null owner subquery rechecks access in the INSERT itself. Board + PR node ID
  // stays unique across retries, open tabs, edited task names and repository renames.
  let added: { id: string } | undefined;
  try {
    [added] = await db.insert(task).values({
      id: randomUUID(), boardId: sql`(${scope})`, projectId, requestId,
      title: item.taskTitle, description: item.description, createdAt: now, requestUpdatedAt: now,
    }).onConflictDoNothing({ target: [task.boardId, task.requestId] }).returning({ id: task.id });
  } catch (error) {
    const cause = error instanceof Error ? String(error.cause ?? error.message) : "";
    if (cause.includes("NOT NULL constraint failed")) forbidden();
    throw error;
  }
  if (added) return added;
  const [saved] = await db.select({ id: task.id }).from(task)
    .where(and(eq(task.boardId, actor.boardId), eq(task.requestId, requestId), exists(scope)));
  if (!saved) forbidden();
  return saved;
}
