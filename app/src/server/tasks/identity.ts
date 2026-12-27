import { createHash, randomBytes, randomUUID } from "node:crypto";
import { and, asc, eq, exists, gt, inArray, isNull, notExists, sql } from "drizzle-orm";
import { mcpGrant } from "../db/schema/oauth.ts";
import { activeAgentOnBoard, type TaskDatabase } from "../db/queries.ts";
import { agent, agentCredential, agentIcon, board, project } from "../db/schema/board.ts";
import { isAgentIconPreset, type AgentIconPresetId } from "../../shared/agent-icons.ts";
import { task, taskEvent, taskState } from "../db/schema/task.ts";
import { saveProject } from "./projects.ts";
import { activeAgentCountSql, boardPlanLimitSql, boardPlanQuery, planIdFromRow } from "../plans/service.ts";
import { resolveBoardPlan } from "../plans/policy.ts";
import { userRestriction } from "../db/schema/operations.ts";
import { acceptedCountForOwner, acceptedQuery, isAccepted, isAcceptedCount } from "../legal.ts";
import {
  bad,
  fields,
  forbidden,
  missing,
  TaskError,
  value,
  type Input,
} from "./validation.ts";

import type { Actor } from "../actor.ts";
export type { Actor };
const digest = (token: string) =>
  createHash("sha256").update(token).digest("hex");
const lastUsedThrottleMs = 60_000;
function unauthorized(): never {
  throw new TaskError(401, "認証が必要です。");
}

function activeAgentQuery(db: TaskDatabase, id: string) {
  return db
    .select({
      boardId: sql<string>`${board.id}`.as("board_id"),
      agentId: sql<string>`${agent.id}`.as("agent_id"),
    })
    .from(agent)
    .innerJoin(board, eq(board.id, agent.boardId))
    .leftJoin(userRestriction, eq(userRestriction.userId, board.ownerId))
    .where(
      and(
        eq(agent.id, id),
        isNull(agent.disabledAt),
        isNull(agent.sourceAgentId),
        isNull(userRestriction.userId),
      ),
    );
}

export async function authenticateBearer(
  db: TaskDatabase,
  authorization: string,
  now = new Date(),
): Promise<
  | { accepted: false }
  | { accepted: true; actor: Actor; touchLastUsed?: () => Promise<unknown> }
> {
  const token = /^Bearer (taka_[A-Za-z0-9_-]{43})$/i.exec(authorization)?.[1];
  if (!token) unauthorized();
  const tokenHash = digest(token);
  const [row] = await db
    .select({
      boardId: sql<string>`${board.id}`.as("board_id"),
      agentId: sql<string>`${agent.id}`.as("agent_id"),
      lastUsedAt: agentCredential.lastUsedAt,
      acceptedCount: acceptedCountForOwner(board.ownerId),
    })
    .from(agentCredential)
    .innerJoin(agent, eq(agent.id, agentCredential.agentId))
    .innerJoin(board, eq(board.id, agent.boardId))
    .leftJoin(userRestriction, eq(userRestriction.userId, board.ownerId))
    .where(
      and(
        eq(agentCredential.tokenHash, tokenHash),
        gt(agentCredential.expiresAt, now),
        isNull(agentCredential.revokedAt),
        isNull(agent.disabledAt),
        isNull(agent.sourceAgentId),
        isNull(userRestriction.userId),
      ),
    );
  if (!row) unauthorized();
  if (!isAcceptedCount(row.acceptedCount)) return { accepted: false };
  const needsTouch =
    !row.lastUsedAt || now.getTime() - row.lastUsedAt.getTime() >= lastUsedThrottleMs;
  return {
    accepted: true,
    actor: { boardId: row.boardId, agentId: row.agentId },
    ...(needsTouch
      ? {
          touchLastUsed: () =>
            db
              .update(agentCredential)
              .set({ lastUsedAt: now })
              .where(
                and(
                  eq(agentCredential.tokenHash, tokenHash),
                  gt(agentCredential.expiresAt, now),
                  isNull(agentCredential.revokedAt),
                ),
              ),
        }
      : {}),
  };
}

export async function bearerAgentId(
  db: TaskDatabase,
  authorization: string,
  now = new Date(),
): Promise<string> {
  const token = /^Bearer (taka_[A-Za-z0-9_-]{43})$/i.exec(authorization)?.[1];
  if (!token) unauthorized();
  const tokenHash = digest(token);
  const [key] = await db
    .select({
      id: agentCredential.agentId,
      lastUsedAt: agentCredential.lastUsedAt,
    })
    .from(agentCredential)
    .where(
      and(
        eq(agentCredential.tokenHash, tokenHash),
        gt(agentCredential.expiresAt, now),
        isNull(agentCredential.revokedAt),
      ),
    );
  if (!key) unauthorized();
  if (!key.lastUsedAt || now.getTime() - key.lastUsedAt.getTime() >= lastUsedThrottleMs) {
    await db
      .update(agentCredential)
      .set({ lastUsedAt: now })
      .where(
        and(
          eq(agentCredential.tokenHash, tokenHash),
          gt(agentCredential.expiresAt, now),
          isNull(agentCredential.revokedAt),
        ),
      );
  }
  return key.id;
}

export async function resolveActor(
  db: TaskDatabase,
  authorization: string | null,
  sessionUser: () => Promise<string | undefined>,
): Promise<Actor> {
  if (authorization !== null) {
    return activeAgent(db, await bearerAgentId(db, authorization));
  }
  const userId = await sessionUser();
  if (!userId) unauthorized();
  const now = new Date();
  const lookup = () =>
    db
      .select({ boardId: board.id })
      .from(board)
      .where(eq(board.ownerId, userId));
  const [[blocked], [existingBoard]] = await db.batch([
    db
      .select({ userId: userRestriction.userId })
      .from(userRestriction)
      .where(eq(userRestriction.userId, userId)),
    lookup(),
  ]);
  if (blocked) forbidden();
  let owner = existingBoard;
  if (!owner) {
    await db
      .insert(board)
      .values({ id: randomUUID(), ownerId: userId, createdAt: now })
      .onConflictDoNothing({ target: board.ownerId });
    [owner] = await lookup();
  }
  return { boardId: owner.boardId, userId };
}

export function userRestrictionQuery(db: TaskDatabase, userId: string) {
  return db
    .select({ userId: userRestriction.userId })
    .from(userRestriction)
    .where(eq(userRestriction.userId, userId));
}

export async function checkActiveUserConsent(
  db: TaskDatabase,
  userId: string,
): Promise<"ok" | "restricted" | "consent_required"> {
  const [consentRows, [blocked]] = await db.batch([
    acceptedQuery(db, { userId }),
    userRestrictionQuery(db, userId),
  ]);
  if (blocked) return "restricted";
  if (!isAccepted(consentRows)) return "consent_required";
  return "ok";
}

export async function resolveSessionAccess(
  db: TaskDatabase,
  userId: string,
): Promise<{ accepted: false } | { accepted: true; actor: Actor }> {
  const now = new Date();
  const lookup = () =>
    db
      .select({ boardId: board.id })
      .from(board)
      .where(eq(board.ownerId, userId));
  const [consentRows, [blocked], [existingBoard]] = await db.batch([
    acceptedQuery(db, { userId }),
    userRestrictionQuery(db, userId),
    lookup(),
  ]);
  if (!isAccepted(consentRows)) return { accepted: false };
  if (blocked) forbidden();
  let owner = existingBoard;
  if (!owner) {
    await db
      .insert(board)
      .values({ id: randomUUID(), ownerId: userId, createdAt: now })
      .onConflictDoNothing({ target: board.ownerId });
    [owner] = await lookup();
  }
  return { accepted: true, actor: { boardId: owner.boardId, userId } };
}

export async function activeAgent(
  db: TaskDatabase,
  id: string,
): Promise<Actor> {
  const [identity] = await activeAgentQuery(db, id);
  return identity ?? unauthorized();
}

export async function activeAgentAccess(
  db: TaskDatabase,
  id: string,
): Promise<{ actor: Actor; accepted: boolean }> {
  const [[identity], consentRows] = await db.batch([
    activeAgentQuery(db, id),
    acceptedQuery(db, { agentId: id }),
  ]);
  if (!identity) unauthorized();
  return { actor: identity, accepted: isAccepted(consentRows) };
}

async function deleteAgent(db: TaskDatabase, boardId: string, userId: string, id: string) {
  const now = new Date();
  const owner = db.select({ id: board.id }).from(board)
    .leftJoin(userRestriction, eq(userRestriction.userId, board.ownerId))
    .where(and(eq(board.id, boardId), eq(board.ownerId, userId), isNull(userRestriction.userId)));
  const target = and(activeAgentOnBoard(boardId, id), exists(owner));
  const work = db.select({ id: taskState.taskId }).from(taskState).where(and(
    eq(taskState.boardId, boardId), eq(taskState.assigneeId, id),
    inArray(taskState.status, ["in_progress", "waiting_for_input"]),
  ));
  // Only a claim or handoff establishes the current assignee. Releasing an
  // unstarted reservation cannot change this guard inside the atomic batch.
  const eligible = and(target, notExists(work));
  const canDelete = exists(db.select({ id: agent.id }).from(agent).where(eligible));
  const proxyIdsSql = sql`(SELECT id FROM agent WHERE source_agent_id = ${id})`;
  const [, , , , , , , , [deleted]] = await db.batch([
    db.update(agentCredential).set({ revokedAt: now }).where(and(
      eq(agentCredential.agentId, id), isNull(agentCredential.revokedAt), canDelete,
    )),
    db.delete(mcpGrant).where(and(eq(mcpGrant.agentId, id), canDelete)),
    db.delete(agentIcon).where(and(eq(agentIcon.agentId, id), canDelete)),
    db.update(task).set({
      assignedAgentId: null, intakeRoutingReason: null, hayateUntil: null,
      assignmentVersion: sql`${task.assignmentVersion} + 1`,
    }).where(and(
      eq(task.boardId, boardId), eq(task.assignedAgentId, id), isNull(task.cancelledAt),
      notExists(db.select({ id: taskEvent.id }).from(taskEvent).where(eq(taskEvent.taskId, task.id))),
      canDelete,
    )),
    db.update(project).set({
      defaults: sql`json_set(${project.defaults}, '$.agentId', NULL)`,
    }).where(and(
      eq(project.boardId, boardId), sql`json_extract(${project.defaults}, '$.agentId') = ${id}`, canDelete,
    )),
    // Also clean up any shared-project proxy rows owned by this source agent.
    // In-progress shared tasks stay intact for handoff/cancel by project admins,
    // while disabling the proxy row blocks further writes immediately.
    db.update(task).set({
      assignedAgentId: null, intakeRoutingReason: null, hayateUntil: null,
      assignmentVersion: sql`${task.assignmentVersion} + 1`,
    }).where(and(
      sql`${task.assignedAgentId} IN ${proxyIdsSql}`,
      isNull(task.cancelledAt),
      isNull(task.ownerCompletedAt),
      notExists(db.select({ id: taskEvent.id }).from(taskEvent).where(eq(taskEvent.taskId, task.id))),
      canDelete,
    )),
    db.update(project).set({
      defaults: sql`json_set(${project.defaults}, '$.agentId', NULL)`,
    }).where(and(
      sql`json_extract(${project.defaults}, '$.agentId') IN ${proxyIdsSql}`,
      canDelete,
    )),
    db.update(agent).set({
      disabledAt: now, manageProjects: false, manageInstructions: false, routeIntake: false, assignScheduleSteps: false,
    }).where(and(
      eq(agent.sourceAgentId, id), isNull(agent.disabledAt), canDelete,
    )),
    db.update(agent).set({ disabledAt: now, manageProjects: false, manageInstructions: false, routeIntake: false, assignScheduleSteps: false })
      .where(eligible).returning({ id: agent.id }),
  ]);
  if (!deleted) {
    const [found] = await db.select({ id: agent.id }).from(agent).where(target);
    if (!found) missing();
    throw new TaskError(409, "進行中・確認待ちのタスクがあります。先に引き継ぎ、完了、または中止してください。");
  }
  return { deleted: true };
}

// One rotatable credential per agent in the first version. Its secret is returned only once.
export async function manage(
  db: TaskDatabase,
  actor: Actor,
  path: string[],
  method: string,
  input: Input,
) {
  if (!actor.userId) forbidden();
  const [resource, id, action] = path;
  const { boardId } = actor;
  const now = new Date();
  if (resource === "agents") {
    if (!id && method === "POST") {
      fields(input, "name", "iconPreset");
      const name = value(input.name, 48);
      const iconPreset: AgentIconPresetId | null =
        input.iconPreset === undefined || input.iconPreset === null
          ? null
          : isAgentIconPreset(input.iconPreset)
            ? input.iconPreset
            : bad();
      const [created] = await db
        .insert(agent)
        .select(
          db
            .select({
              id: sql<string>`${randomUUID()}`.as("id"),
              boardId: board.id,
              name: sql<string>`${name}`.as("name"),
              createdAt: sql<Date>`${now.getTime()}`.as("created_at"),
              disabledAt: sql`NULL`.as("disabled_at"),
              lastPatrolAt: sql`NULL`.as("last_patrol_at"),
              manageInstructions: sql<boolean>`0`.as("manage_instructions"),
              routeIntake: sql<boolean>`0`.as("route_intake"),
              assignScheduleSteps: sql<boolean>`0`.as("assign_schedule_steps"),
              manageProjects: sql<boolean>`0`.as("manage_projects"),
              iconPreset: sql<AgentIconPresetId | null>`${iconPreset}`.as("icon_preset"),
              sourceAgentId: sql<string | null>`NULL`.as("source_agent_id"),
              proxyProjectId: sql<string | null>`NULL`.as("proxy_project_id"),
              proxyUserId: sql<string | null>`NULL`.as("proxy_user_id"),
            })
            .from(board)
            .where(
              and(
                eq(board.id, boardId),
                sql`(${boardPlanLimitSql(boardId, "activeAgentLimit")} IS NULL OR ${activeAgentCountSql(boardId)} < ${boardPlanLimitSql(boardId, "activeAgentLimit")})`,
              ),
            ),
        )
        .returning();
      if (!created)
        throw new TaskError(
          429,
          "現在のプランでは有効な AI エージェントの上限に達しています。不要なエージェントを削除するか、プラン画面からプランを変更してください。",
        );
      return created;
    }
    if (path.length === 2 && method === "DELETE") {
      fields(input);
      return deleteAgent(db, boardId, actor.userId, id);
    }
    if (path.length === 2 && method === "PATCH") {
      const permissions = ["manageProjects", "manageInstructions", "routeIntake", "assignScheduleSteps"] as const;
      fields(input, ...permissions, "iconPreset");
      const changes: Partial<Pick<typeof agent.$inferInsert, typeof permissions[number] | "iconPreset">> = {};
      for (const key of permissions) {
        if (!Object.hasOwn(input, key)) continue;
        const enabled = input[key];
        if (typeof enabled !== "boolean") bad();
        changes[key] = enabled;
      }
      if (Object.hasOwn(input, "iconPreset")) {
        const preset = input.iconPreset;
        if (preset !== null && !isAgentIconPreset(preset)) bad();
        changes.iconPreset = preset;
      }
      if (!Object.keys(changes).length) bad();
      const updateOwn = db
        .update(agent)
        .set(changes)
        .where(activeAgentOnBoard(boardId, id))
        .returning({
          manageProjects: agent.manageProjects,
          manageInstructions: agent.manageInstructions,
          routeIntake: agent.routeIntake,
          assignScheduleSteps: agent.assignScheduleSteps,
          iconPreset: agent.iconPreset,
        });
      const [updated] = "iconPreset" in changes
        ? (await db.batch([
            updateOwn,
            db
              .update(agent)
              .set({ iconPreset: changes.iconPreset })
              .where(
                and(
                  eq(agent.sourceAgentId, id),
                  isNull(agent.disabledAt),
                  exists(db.select({ id: agent.id }).from(agent).where(activeAgentOnBoard(boardId, id))),
                ),
              ),
          ]))[0]
        : await updateOwn;
      if (!updated) missing();
      return {
        ...("manageProjects" in changes ? { manageProjects: updated.manageProjects } : {}),
        ...("manageInstructions" in changes ? { manageInstructions: updated.manageInstructions } : {}),
        ...("routeIntake" in changes ? { routeIntake: updated.routeIntake } : {}),
        ...("assignScheduleSteps" in changes ? { assignScheduleSteps: updated.assignScheduleSteps } : {}),
        ...("iconPreset" in changes ? { iconPreset: updated.iconPreset } : {}),
      };
    }
    if (
      path.length !== 3 ||
      (action !== "key" && !(action === "oauth" && method === "DELETE")) ||
      !["POST", "DELETE"].includes(method)
    )
      missing();
    fields(input);
    if (method === "DELETE") {
      const [target] = await db.select({ id: agent.id }).from(agent).where(activeAgentOnBoard(boardId, id));
      if (!target) missing();
    }
    if (action === "oauth") {
      await db.delete(mcpGrant).where(eq(mcpGrant.agentId, id));
      return { revoked: true };
    }
    if (method === "DELETE") {
      await db
        .update(agentCredential)
        .set({ revokedAt: now })
        .where(
          and(
            eq(agentCredential.agentId, id),
            isNull(agentCredential.revokedAt),
          ),
        );
      return { revoked: true };
    }
    const token = "taka_" + randomBytes(32).toString("base64url");
    const expiresAt = new Date(now.getTime() + 90 * 86400000);
    const attrs = {
      tokenHash: digest(token),
      createdAt: now,
      expiresAt,
      revokedAt: null,
      lastUsedAt: null,
    };
    // A concurrent deletion must also prevent a late key (re)issue.
    const [issued] = await db
      .insert(agentCredential)
      .select(db.select({
        id: agent.id,
        agentId: agent.id,
        tokenHash: sql<string>`${attrs.tokenHash}`.as("token_hash"),
        createdAt: sql<Date>`${now.getTime()}`.as("created_at"),
        expiresAt: sql<Date>`${expiresAt.getTime()}`.as("expires_at"),
        lastUsedAt: sql`NULL`.as("last_used_at"),
        revokedAt: sql`NULL`.as("revoked_at"),
      }).from(agent).where(activeAgentOnBoard(boardId, id)))
      .onConflictDoUpdate({ target: agentCredential.id, set: attrs })
      .returning({ id: agentCredential.id });
    if (!issued) missing();
    return { token, expiresAt };
  }
  if (resource === "projects") {
    if (path.length === 1 && method === "POST")
      return saveProject(db, actor, input);
    if (path.length === 2 && method === "PATCH") {
      // Keep the existing Web API's full name-and-color update contract.
      value(input.name, 48);
      value(input.color, 7);
      return saveProject(db, actor, input, id);
    }
  }
  missing();
}

export function ownerBoardQuery(db: TaskDatabase, userId: string) {
  return db
    .select({ boardId: board.id })
    .from(board)
    .where(eq(board.ownerId, userId));
}

export async function oauthAuthorizeBoardData(db: TaskDatabase, boardId: string) {
  const [choices, [planRow]] = await db.batch([
    db
      .select({
        id: agent.id,
        name: agent.name,
        iconPreset: agent.iconPreset,
        iconRevision: agentIcon.revision,
      })
      .from(agent)
      .leftJoin(agentIcon, eq(agentIcon.agentId, agent.id))
      .where(
        and(
          eq(agent.boardId, boardId),
          isNull(agent.disabledAt),
          isNull(agent.sourceAgentId),
        ),
      )
      .orderBy(asc(agent.createdAt), asc(agent.id)),
    boardPlanQuery(db, boardId),
  ]);
  return {
    choices,
    plan: resolveBoardPlan(planIdFromRow(planRow)),
  };
}
