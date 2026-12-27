import { diagnostic } from "../db/schema/telemetry.ts";
import { diagnosticLifetime, type Diagnostic, type Source } from "../diagnostics.ts";
import { randomUUID } from "node:crypto";
import { and, eq, isNull, lt, or, sql, type SQL } from "drizzle-orm";
import { integer, sqliteView, text } from "drizzle-orm/sqlite-core";
import { credentials } from "./credentials.ts";
import type { TaskDatabase } from "../db/queries.ts";
import {
  announcement,
  operator,
  systemLog,
  userRestriction,
} from "../db/schema/operations.ts";
import {
  bad,
  conflict,
  fields,
  forbidden,
  missing,
  value,
  TaskError,
  type Input,
} from "../tasks/validation.ts";

export const people = sqliteView("admin_user", {
  id: text("id").notNull(),
  name: text("name").notNull(),
  email: text("email").notNull(),
  verified: integer("verified", { mode: "boolean" }).notNull(),
  registeredAt: integer("registered_at", { mode: "timestamp_ms" }).notNull(),
}).existing();

type Role = typeof operator.$inferSelect.role;
export type Staff = { id: string; name: string; role: Role };

function eligible(id: string) {
  return sql`EXISTS (SELECT 1 FROM admin_user u WHERE u.id=${id} AND u.verified=1
 AND NOT EXISTS(SELECT 1 FROM user_restriction WHERE user_id=u.id))`;
}

// audit_actor rejects NULL. Check the current role and the expected target version
// in the first statement of the same SQLite/D1 batch as the protected write.
function audit(
  db: TaskDatabase,
  id: string,
  code: string,
  targetType: string,
  targetId: string,
  guard: SQL,
) {
  return db
    .insert(systemLog)
    .values({
      id: randomUUID(),
      kind: "audit",
      code,
      targetType,
      targetId,
      occurredAt: new Date(),
      actorId: sql`CASE WHEN ${eligible(id)} AND (${guard}) THEN ${id} END`,
    });
}

export function identifyQuery(db: TaskDatabase, id: string) {
  return db
    .select({ name: people.name, email: people.email, role: operator.role })
    .from(people)
    .leftJoin(operator, eq(operator.userId, people.id))
    .where(and(eq(people.id, id), eligible(id)));
}

export function touchOperatorAccess(
  db: TaskDatabase,
  userId: string,
  now = new Date(),
  throttleMs = 60_000,
) {
  const staleBefore = new Date(now.getTime() - throttleMs);
  return db
    .update(operator)
    .set({ lastAccessedAt: now })
    .where(
      and(
        eq(operator.userId, userId),
        or(isNull(operator.lastAccessedAt), lt(operator.lastAccessedAt, staleBefore)),
      ),
    );
}

export async function resolveIdentify(
  db: TaskDatabase,
  id: string,
  account: { name: string; email: string; role: Role | null } | undefined,
  bootstrap = "",
): Promise<Staff | undefined> {
  if (!account) return;
  if (account.role) return { id, name: account.name || "運営者", role: account.role };
  const lookup = async () => {
    const [row] = await db
      .select({ role: operator.role })
      .from(operator)
      .where(eq(operator.userId, id));
    if (row) return { id, name: account.name || "運営者", role: row.role };
  };
  if (
    !bootstrap
      .split(",")
      .some(
        (email) =>
          email.trim().toLowerCase() === account.email.toLowerCase() &&
          email.trim(),
      )
  )
    return;
  const [any] = await db
    .select({ id: operator.userId })
    .from(operator)
    .limit(1);
  if (any) return;
  try {
    await db.batch([
      audit(
        db,
        id,
        "operator.bootstrap",
        "operator",
        id,
        sql`NOT EXISTS (SELECT 1 FROM operator) AND EXISTS(SELECT 1 FROM admin_user WHERE id=${id} AND email=${account.email})`,
      ),
      db
        .insert(operator)
        .values({ userId: id, role: "admin", grantedAt: new Date() }),
    ]);
  } catch (error) {
    if (!isConflict(error)) throw error;
  }
  return lookup();
}

export async function identify(
  db: TaskDatabase,
  id: string,
  bootstrap = "",
): Promise<Staff | undefined> {
  const [account] = await identifyQuery(db, id);
  return resolveIdentify(db, id, account, bootstrap);
}

function isConflict(error: unknown): error is Error {
  return (
    error instanceof Error &&
    /audit_actor|UNIQUE constraint failed/.test(
      error.message + String(error.cause),
    )
  );
}

function version(input: unknown) {
  if (typeof input !== "number" || !Number.isSafeInteger(input) || input < 0)
    bad();
  return input;
}

export async function change(
  db: TaskDatabase,
  actor: Staff,
  input: Input,
  schema: "local" | "d1" = "local",
) {
  const { action } = input;
  if (action === "diagnose" && actor.role !== "admin") forbidden();
  const creating = action === "createPasswordUser" || action === "createEmailUser";
  const staffing = action === "add" || action === "role" || action === "remove";
  if (
    actor.role === "viewer" ||
    ((staffing || creating) && actor.role !== "admin")
  )
    forbidden();
  const now = new Date();
  const log = (code: string, type: string, target: string, condition: SQL) =>
    audit(
      db,
      actor.id,
      code,
      type,
      target,
      sql`EXISTS(SELECT 1 FROM operator WHERE user_id=${actor.id} AND role=${actor.role}) AND (${condition})`,
    );
  try {
    if (action === "diagnose") {
      fields(input, "action", "id");
      const id = value(input.id, 36);
      const [row] = await db.select().from(diagnostic)
        .where(and(eq(diagnostic.id, id), sql`${diagnostic.at} > ${Date.now() - diagnosticLifetime}`));
      if (!row) missing();
      // A revoked operator must not get the data even if the initial lookup succeeded.
      await log("diagnostic.read", "system_log", id, sql`1`);
      return row;
    }
    if (creating) {
      const id = randomUUID();
      const inserts = await credentials(db, schema, id, now, input);
      await db.batch([log("user.create", "user", id, sql`1`), ...inserts]);
      return { id };
    }
    if (action === "suspend" || action === "restore") {
      const id = value(input.id, 128);
      if (id === actor.id) forbidden();
      const allowed = sql`EXISTS(SELECT 1 FROM user WHERE id=${id}) AND NOT EXISTS(SELECT 1 FROM operator WHERE user_id=${id})`;
      if (action === "suspend") {
        fields(input, "action", "id", "reason");
        const reason = value(input.reason, 200);
        await db.batch([
          log(
            "user.suspend",
            "user",
            id,
            sql`${allowed} AND NOT EXISTS(SELECT 1 FROM user_restriction WHERE user_id=${id})`,
          ),
          db
            .insert(userRestriction)
            .values({ userId: id, kind: "suspended", since: now, reason }),
        ]);
      } else {
        fields(input, "action", "id", "version");
        const since = version(input.version);
        await db.batch([
          log(
            "user.restore",
            "user",
            id,
            sql`${allowed} AND EXISTS(SELECT 1 FROM user_restriction WHERE user_id=${id} AND kind='suspended' AND since=${since})`,
          ),
          db
            .delete(userRestriction)
            .where(
              and(
                eq(userRestriction.userId, id),
                eq(userRestriction.kind, "suspended"),
              ),
            ),
        ]);
      }
      return { id };
    }
    if (staffing) {
      if (action === "add") fields(input, "action", "email", "role");
      else
        fields(
          input,
          "action",
          "id",
          "version",
          ...(action === "remove" ? [] : ["role"]),
        );
      const role = input.role;
      if (action === "add") {
        const email = value(input.email, 254).toLowerCase();
        const [person] = await db
          .select({ id: people.id })
          .from(people)
          .where(eq(people.email, email));
        if (!person) missing();
        if (role !== "admin" && role !== "editor" && role !== "viewer") bad();
        await db.batch([
          log(
            "operator.add." + role,
            "operator",
            person.id,
            sql`${eligible(person.id)} AND EXISTS(SELECT 1 FROM admin_user WHERE id=${person.id} AND email=${email})`,
          ),
          db
            .insert(operator)
            .values({ userId: person.id, role, grantedAt: now }),
        ]);
        return { id: person.id };
      }
      const id = value(input.id, 128);
      if (id === actor.id) forbidden();
      const previous = version(input.version);
      // A different, active admin must be executing this batch, preserving the last admin.
      const guard = sql`EXISTS(SELECT 1 FROM operator WHERE user_id=${id} AND granted_at=${previous})`;
      if (action === "remove") {
        await db.batch([
          log("operator.remove", "operator", id, guard),
          db.delete(operator).where(eq(operator.userId, id)),
        ]);
      } else {
        if (role !== "admin" && role !== "editor" && role !== "viewer") bad();
        await db.batch([
          log(
            "operator.role." + role,
            "operator",
            id,
            sql`${guard} AND ${eligible(id)}`,
          ),
          db
            .update(operator)
            .set({
              role,
              grantedAt: new Date(Math.max(previous + 1, now.getTime())),
            })
            .where(eq(operator.userId, id)),
        ]);
      }
      return { id };
    }
    if (action === "notice") {
      const create = input.id === undefined;
      fields(
        input,
        "action",
        "title",
        "body",
        "category",
        "status",
        ...(create ? [] : ["id", "version"]),
      );
      const { category, status } = input;
      if (
        category !== "maintenance" &&
        category !== "feature" &&
        category !== "news"
      )
        bad();
      if (status !== "published" && status !== "draft" && status !== "ended")
        bad();
      const id = create ? randomUUID() : value(input.id, 128);
      const [old] = create
        ? []
        : await db.select().from(announcement).where(eq(announcement.id, id));
      if (
        !create &&
        (!old || old.updatedAt.getTime() !== version(input.version))
      )
        conflict();
      if (status === "ended" && !old?.publishedAt) bad();
      if (status === "draft" && old?.publishedAt && old.publishedAt <= now)
        bad();
      const updatedAt = new Date(
        Math.max(now.getTime(), (old?.updatedAt.getTime() ?? 0) + 1),
      );
      const data: typeof announcement.$inferInsert = {
        id,
        authorId: actor.id,
        title: value(input.title, 80),
        body: value(input.body, 2000),
        category,
        createdAt: old?.createdAt ?? now,
        updatedAt,
        publishedAt:
          status === "published"
            ? old?.publishedAt && old.publishedAt <= now
              ? old.publishedAt
              : now
            : null,
        endedAt: status === "ended" ? now : null,
      };
      const code =
        status === "published" && old?.publishedAt ? "update" : status;
      const entry = log(
        "notice." + code,
        "announcement",
        id,
        old
          ? sql`EXISTS(SELECT 1 FROM announcement WHERE id=${id} AND updated_at=${old.updatedAt.getTime()})`
          : sql`1`,
      );
      if (old)
        await db.batch([
          entry,
          db.update(announcement).set(data).where(eq(announcement.id, id)),
        ]);
      else await db.batch([entry, db.insert(announcement).values(data)]);
      return { id };
    }
    bad();
  } catch (error) {
    if (isConflict(error)) {
      if (
        creating &&
        /UNIQUE constraint failed: (?:user\.email|index ['"]?user_login_identity_uidx)/.test(
          String(error) + String(error.cause),
        )
      )
        throw new TaskError(409, "このログインIDは使用できません。");
      conflict();
    }
    throw error;
  }
}

export async function recordFailure(
  db: TaskDatabase,
  source: Source,
  status: number,
  info?: ReturnType<Diagnostic["finish"]>,
) {
  const id = randomUUID();
  const log = db.insert(systemLog).values({
      id,
      kind:
        source === "auth" || status === 401 || status === 403
          ? "auth_error"
          : "api_error",
      code: source + "." + status,
      occurredAt: new Date(),
    });
  if (info) await db.batch([log, db.insert(diagnostic).values({ ...info, id })]);
  else await log;
  return id;
}
