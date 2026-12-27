import { and, desc, eq, exists, lt, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import type { TaskDatabase } from "./db/queries.ts";
import { agent, board } from "./db/schema/board.ts";
import {
  legalAcceptance as a,
  legalDocument as d,
  legalKinds,
} from "./db/schema/legal.ts";
import {
  bad,
  conflict,
  fields,
  forbidden,
  type Input,
} from "./tasks/validation.ts";

export type Kind = (typeof legalKinds)[number];
const current = sql`${d.version}=(select max(v.version) from legal_document v where v.kind=${d.kind})`;

// Query the published versions on every request, including requests with existing AI credentials.
export function acceptedQuery(
  db: TaskDatabase,
  owner: { userId: string } | { boardId: string } | { agentId: string },
) {
  const userId =
    "userId" in owner
      ? owner.userId
      : "boardId" in owner
        ? db
            .select({ id: board.ownerId })
            .from(board)
            .where(eq(board.id, owner.boardId))
        : db
            .select({ id: board.ownerId })
            .from(agent)
            .innerJoin(board, eq(board.id, agent.boardId))
            .where(eq(agent.id, owner.agentId));
  return db
    .select({ kind: d.kind })
    .from(d)
    .innerJoin(
      a,
      and(eq(a.kind, d.kind), eq(a.version, d.version), eq(a.userId, userId)),
    )
    .where(current);
}

export function isAccepted(rows: { kind: string }[]) {
  return rows.length === legalKinds.length;
}

export function acceptedCountForOwner(ownerId: typeof board.ownerId) {
  return sql<number>`(
    SELECT count(*) FROM legal_document d
    INNER JOIN legal_acceptance a
      ON a.kind = d.kind AND a.version = d.version AND a.user_id = ${ownerId}
    WHERE d.version = (SELECT max(v.version) FROM legal_document v WHERE v.kind = d.kind)
  )`.as("accepted_count");
}

export function isAcceptedCount(count: number) {
  return count === legalKinds.length;
}

export async function accepted(
  db: TaskDatabase,
  owner: { userId: string } | { boardId: string } | { agentId: string },
) {
  return isAccepted(await acceptedQuery(db, owner));
}

export async function consentStatus(db: TaskDatabase, userId: string) {
  const prior = alias(a, "prior_acceptance");
  const rows = await db
    .select({
      kind: d.kind,
      version: d.version,
      summary: d.summary,
      publishedOn: d.publishedOn,
      acceptedAt: a.acceptedAt,
      previouslyAccepted: exists(
        db
          .select({ version: prior.version })
          .from(prior)
          .where(
            and(
              eq(prior.userId, userId),
              eq(prior.kind, d.kind),
              lt(prior.version, d.version),
            ),
          ),
      ).mapWith(Boolean),
    })
    .from(d)
    .leftJoin(
      a,
      and(eq(a.kind, d.kind), eq(a.version, d.version), eq(a.userId, userId)),
    )
    .where(current)
    .orderBy(desc(d.kind));
  if (rows.length !== legalKinds.length)
    throw new Error("Missing legal documents");
  return rows;
}

export function consentHistoryQuery(db: TaskDatabase, userId: string) {
  return db
    .select({ kind: a.kind, version: a.version, acceptedAt: a.acceptedAt })
    .from(a)
    .where(eq(a.userId, userId))
    .orderBy(desc(a.acceptedAt), desc(a.kind));
}

export async function consentHistory(db: TaskDatabase, userId: string) {
  return consentHistoryQuery(db, userId);
}

export async function accept(db: TaskDatabase, userId: string, input: Input) {
  fields(input, "subject", "terms", "privacy", "confirmed");
  if (input.subject !== userId) forbidden();
  const rows = await consentStatus(db, userId);
  const confirmed = input.confirmed;
  if (
    !Array.isArray(confirmed) ||
    confirmed.some((k) => !legalKinds.includes(k))
  )
    bad();
  for (const row of rows) {
    if (input[row.kind] !== row.version) conflict();
    if (!row.acceptedAt && !confirmed.includes(row.kind))
      bad("未同意の文書を確認してください。");
  }
  const acceptedAt = new Date();
  // The trigger checks both versions again inside one statement, including on retries.
  try {
    await db
      .insert(a)
      .values(
        rows.map(({ kind, version }) => ({
          kind,
          version,
          userId,
          acceptedAt,
        })),
      );
  } catch (error) {
    if (
      error instanceof Error &&
      (error.message.includes("stale legal version") ||
        String(error.cause).includes("stale legal version"))
    )
      conflict();
    throw error;
  }
}

export function documentQuery(db: TaskDatabase, kind: Kind, version?: number) {
  return db
    .select()
    .from(d)
    .where(
      and(
        eq(d.kind, kind),
        version === undefined ? current : eq(d.version, version),
      ),
    );
}

export async function document(db: TaskDatabase, kind: Kind, version?: number) {
  const [row] = await documentQuery(db, kind, version);
  return row;
}

export function editionsQuery(db: TaskDatabase, kind: Kind) {
  return db
    .select({
      version: d.version,
      publishedOn: d.publishedOn,
      summary: d.summary,
    })
    .from(d)
    .where(eq(d.kind, kind))
    .orderBy(desc(d.version));
}

export async function editions(db: TaskDatabase, kind: Kind) {
  return editionsQuery(db, kind);
}

export function consentRequired() {
  return Response.json(
    {
      code: "CONSENT_REQUIRED",
      error: "TAKAで利用規約とプライバシーポリシーをご確認ください。",
    },
    { status: 403, headers: { "Cache-Control": "private, no-store" } },
  );
}
