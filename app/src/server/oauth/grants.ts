import { createHash, randomUUID } from "node:crypto";
import { and, eq, gt, isNull, or, sql } from "drizzle-orm";
import type { TaskDatabase } from "../db/queries.ts";
import { agent, board } from "../db/schema/board.ts";
import { mcpGrant as grant } from "../db/schema/oauth.ts";
import { userRestriction } from "../db/schema/operations.ts";
import { acceptedCountForOwner, isAcceptedCount } from "../legal.ts";
import { activeAgent, type Actor } from "../tasks/identity.ts";
import { TaskError } from "../tasks/validation.ts";
import { equal, hash, random, sign, type authorization } from "./protocol.ts";

type Approval = NonNullable<ReturnType<typeof authorization>>;
export async function issueCode(
  db: TaskDatabase,
  boardId: string,
  agentId: string,
  request: Approval,
) {
  const [owned] = await db
    .select({ id: agent.id })
    .from(agent)
    .where(
      and(
        eq(agent.boardId, boardId),
        eq(agent.id, agentId),
        isNull(agent.disabledAt),
        isNull(agent.sourceAgentId),
      ),
    );
  if (!owned) return null;
  const code = random();
  const row = {
    id: randomUUID(),
    agentId,
    clientHash: request.clientHash,
    clientName: request.clientName,
    codeHash: hash(code),
    challenge: request.challenge,
    redirectUri: request.redirectUri,
    accessHash: null,
    accessUntil: null,
    refreshHash: null,
    lastUsedAt: null,
    expiresAt: new Date(Date.now() + 300_000),
  };
  await db
    .insert(grant)
    .values(row)
    .onConflictDoUpdate({ target: grant.agentId, set: row });
  return code;
}

const ttl = 3600;
export async function exchange(db: TaskDatabase, p: URLSearchParams) {
  const clientHash = hash(p.get("client_id") ?? "");
  const now = Date.now();
  const active = and(
    eq(grant.clientHash, clientHash),
    gt(grant.expiresAt, new Date(now)),
  );
  const refresh = p.get("grant_type") === "refresh_token";
  let condition;
  let familyId: string | undefined;
  if (refresh) {
    const token = p.get("refresh_token") ?? "";
    const [id, nonce, signature, ...extra] = token.split(".");
    if (
      !signature ||
      extra.length ||
      !equal(signature, sign("refresh", clientHash + "." + id + "." + nonce))
    )
      return null;
    condition = and(
      active,
      eq(grant.id, id),
      eq(grant.refreshHash, hash(token)),
    );
    familyId = id;
  } else {
    const verifier = p.get("code_verifier") ?? "";
    if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return null;
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    condition = and(
      active,
      eq(grant.codeHash, hash(p.get("code") ?? "")),
      eq(grant.redirectUri, p.get("redirect_uri") ?? ""),
      eq(grant.challenge, challenge),
    );
  }
  const [row] = await db
    .select({ id: grant.id, expires: grant.expiresAt })
    .from(grant)
    .where(condition);
  // A correctly signed token that lost the rotation race or has already
  // been spent invalidates only its own family, never a later consent.
  async function rejected() {
    if (familyId) await db.delete(grant).where(eq(grant.id, familyId));
    return null;
  }
  if (!row) return rejected();
  const access = "taka_mcp_" + random();
  const family = row.id + "." + random();
  const next = family + "." + sign("refresh", clientHash + "." + family);
  const expiresAt = refresh ? row.expires : new Date(now + 30 * 86400000);
  const accessUntil = new Date(Math.min(expiresAt.getTime(), now + ttl * 1000));
  // Compare-and-swap the exact single-use code / refresh digest, including on D1.
  const [updated] = await db
    .update(grant)
    .set({
      codeHash: null,
      challenge: null,
      redirectUri: null,
      accessHash: hash(access),
      accessUntil,
      refreshHash: hash(next),
      expiresAt,
    })
    .where(condition)
    .returning({ id: grant.id });
  if (!updated) return rejected();
  return {
    access_token: access,
    token_type: "Bearer",
    expires_in: Math.floor((accessUntil.getTime() - now) / 1000),
    refresh_token: next,
    scope: "mcp",
  };
}

export async function revoke(
  db: TaskDatabase,
  clientId: string,
  token: string,
) {
  const digest = hash(token);
  await db
    .delete(grant)
    .where(
      and(
        eq(grant.clientHash, hash(clientId)),
        or(eq(grant.refreshHash, digest), eq(grant.accessHash, digest)),
      ),
    );
}

const lastUsedThrottleMs = 60_000;

export async function authenticateOAuth(
  db: TaskDatabase,
  token: string,
  now = new Date(),
): Promise<
  | { accepted: false }
  | { accepted: true; actor: Actor; touchLastUsed?: () => Promise<unknown> }
> {
  const accessHash = hash(token);
  const [row] = await db
    .select({
      boardId: sql<string>`${board.id}`.as("board_id"),
      agentId: sql<string>`${agent.id}`.as("agent_id"),
      lastUsedAt: grant.lastUsedAt,
      acceptedCount: acceptedCountForOwner(board.ownerId),
    })
    .from(grant)
    .innerJoin(agent, eq(agent.id, grant.agentId))
    .innerJoin(board, eq(board.id, agent.boardId))
    .leftJoin(userRestriction, eq(userRestriction.userId, board.ownerId))
    .where(
      and(
        eq(grant.accessHash, accessHash),
        gt(grant.accessUntil, now),
        gt(grant.expiresAt, now),
        isNull(agent.disabledAt),
        isNull(agent.sourceAgentId),
        isNull(userRestriction.userId),
      ),
    );
  if (!row) throw new TaskError(401, "認証が必要です。");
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
              .update(grant)
              .set({ lastUsedAt: now })
              .where(
                and(
                  eq(grant.accessHash, accessHash),
                  gt(grant.accessUntil, now),
                  gt(grant.expiresAt, now),
                ),
              ),
        }
      : {}),
  };
}

export async function oauthAgentId(db: TaskDatabase, token: string, now = new Date()) {
  const accessHash = hash(token);
  const [key] = await db
    .select({ id: grant.agentId, lastUsedAt: grant.lastUsedAt })
    .from(grant)
    .where(
      and(
        eq(grant.accessHash, accessHash),
        gt(grant.accessUntil, now),
        gt(grant.expiresAt, now),
      ),
    );
  if (!key) throw new TaskError(401, "認証が必要です。");
  if (!key.lastUsedAt || now.getTime() - key.lastUsedAt.getTime() >= lastUsedThrottleMs) {
    await db
      .update(grant)
      .set({ lastUsedAt: now })
      .where(
        and(
          eq(grant.accessHash, accessHash),
          gt(grant.accessUntil, now),
          gt(grant.expiresAt, now),
        ),
      );
  }
  return key.id;
}

export async function oauthActor(db: TaskDatabase, token: string) {
  return activeAgent(db, await oauthAgentId(db, token));
}
