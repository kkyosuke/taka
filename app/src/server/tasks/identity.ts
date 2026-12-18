import { createHash, randomBytes, randomUUID } from "node:crypto";
import { and, eq, gt, isNull } from "drizzle-orm";
import { mcpGrant } from "../db/schema/oauth.ts";
import type { TaskDatabase } from "../db/queries.ts";
import { agent, agentCredential, board } from "../db/schema/board.ts";
import { saveProject } from "./projects.ts";
import { userRestriction } from "../db/schema/operations.ts";
import {
  bad,
  fields,
  forbidden,
  missing,
  TaskError,
  value,
  type Input,
} from "./validation.ts";

export type Actor = { boardId: string } & (
  | { userId: string; agentId?: never }
  | { agentId: string; userId?: never }
);
const digest = (token: string) =>
  createHash("sha256").update(token).digest("hex");
function unauthorized(): never {
  throw new TaskError(401, "認証が必要です。");
}

export async function resolveActor(
  db: TaskDatabase,
  authorization: string | null,
  sessionUser: () => Promise<string | undefined>,
): Promise<Actor> {
  const now = new Date();
  if (authorization !== null) {
    const token = /^Bearer (taka_[A-Za-z0-9_-]{43})$/i.exec(authorization)?.[1];
    if (!token) unauthorized();
    const [key] = await db
      .update(agentCredential)
      .set({ lastUsedAt: now })
      .where(
        and(
          eq(agentCredential.tokenHash, digest(token)),
          gt(agentCredential.expiresAt, now),
          isNull(agentCredential.revokedAt),
        ),
      )
      .returning({ id: agentCredential.agentId });
    if (!key) unauthorized();
    return activeAgent(db, key.id);
  }
  const userId = await sessionUser();
  if (!userId) unauthorized();
  const [blocked] = await db
    .select()
    .from(userRestriction)
    .where(eq(userRestriction.userId, userId));
  if (blocked) forbidden();
  const lookup = () =>
    db
      .select({ boardId: board.id })
      .from(board)
      .where(eq(board.ownerId, userId));
  let [owner] = await lookup();
  if (!owner) {
    await db
      .insert(board)
      .values({ id: randomUUID(), ownerId: userId, createdAt: now })
      .onConflictDoNothing({ target: board.ownerId });
    [owner] = await lookup();
  }
  return { boardId: owner.boardId, userId };
}

export async function activeAgent(
  db: TaskDatabase,
  id: string,
): Promise<Actor> {
  const [identity] = await db
    .select({ boardId: board.id, agentId: agent.id })
    .from(agent)
    .innerJoin(board, eq(board.id, agent.boardId))
    .leftJoin(userRestriction, eq(userRestriction.userId, board.ownerId))
    .where(
      and(
        eq(agent.id, id),
        isNull(agent.disabledAt),
        isNull(userRestriction.userId),
      ),
    );
  return identity ?? unauthorized();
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
      fields(input, "name");
      const [created] = await db
        .insert(agent)
        .values({
          id: randomUUID(),
          boardId,
          name: value(input.name, 48),
          createdAt: now,
        })
        .returning();
      return created;
    }
    if (path.length === 2 && method === "PATCH") {
      fields(input, "manageProjects", "routeIntake");
      const changes: { manageProjects?: boolean; routeIntake?: boolean } = {};
      for (const key of ["manageProjects", "routeIntake"] as const) {
        if (!Object.hasOwn(input, key)) continue;
        const enabled = input[key];
        if (typeof enabled !== "boolean") bad();
        changes[key] = enabled;
      }
      if (!Object.keys(changes).length) bad();
      const [updated] = await db
        .update(agent)
        .set(changes)
        .where(
          and(eq(agent.id, id), eq(agent.boardId, boardId), isNull(agent.disabledAt)),
        )
        .returning({ manageProjects: agent.manageProjects, routeIntake: agent.routeIntake });
      if (!updated) missing();
      return {
        ...("manageProjects" in changes ? { manageProjects: updated.manageProjects } : {}),
        ...("routeIntake" in changes ? { routeIntake: updated.routeIntake } : {}),
      };
    }
    if (
      path.length !== 3 ||
      (action !== "key" && !(action === "oauth" && method === "DELETE")) ||
      !["POST", "DELETE"].includes(method)
    )
      missing();
    fields(input);
    const [target] = await db
      .select()
      .from(agent)
      .where(
        and(
          eq(agent.boardId, boardId),
          eq(agent.id, id),
          isNull(agent.disabledAt),
        ),
      );
    if (!target) missing();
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
    await db
      .insert(agentCredential)
      .values({ id, agentId: id, ...attrs })
      .onConflictDoUpdate({ target: agentCredential.id, set: attrs });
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
