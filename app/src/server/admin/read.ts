import { checkAlerts } from "../alerts.ts";
import { formatPerformanceSummary, metricsQuery, performanceSummaryQuery } from "../metrics.ts";
import { statsDay as jstDay } from "../stats-day.ts";
import { formatHealth, healthQueries } from "../health.ts";
import { diagnostic } from "../db/schema/telemetry.ts";
import { diagnosticLifetime } from "../diagnostics.ts";
import { legalDocument, legalAcceptance } from "../db/schema/legal.ts";
import {
  inArray,
  max,
  and,
  asc,
  desc,
  eq,
  isNull,
  lte,
  sql,
  type SQL,
} from "drizzle-orm";
import type { TaskDatabase } from "../db/queries.ts";
import { agent, agentCredential, board } from "../db/schema/board.ts";
import {
  announcement,
  connectionHistory,
  operator,
  systemLog,
  userRestriction,
} from "../db/schema/operations.ts";
import { task } from "../db/schema/task.ts";
import { bad, missing, value } from "../tasks/validation.ts";
import { loginId } from "../../shared/login-id.ts";
import { people } from "./service.ts";

export async function publicNews(db: TaskDatabase, now = new Date()) {
  return db
    .select({
      title: announcement.title,
      category: announcement.category,
      body: announcement.body,
      publishedAt: announcement.publishedAt,
    })
    .from(announcement)
    .where(
      and(lte(announcement.publishedAt, now), isNull(announcement.endedAt)),
    )
    .orderBy(desc(announcement.publishedAt), desc(announcement.id))
    .limit(20);
}

const day = 86400000;
const bucket = (time: SQL) =>
  sql<number>`cast((${time}+32400000)/86400000 as integer)`;
const count = sql<number>`count(*)`;
const logs = {
  id: systemLog.id,
  kind: systemLog.kind,
  code: systemLog.code,
  actorId: systemLog.actorId,
  targetType: systemLog.targetType,
  targetId: systemLog.targetId,
  at: systemLog.occurredAt,
};

export async function dashboard(db: TaskDatabase, now = new Date(), period=30) {
  const today = jstDay(now.getTime());
  const days = Array.from({ length: 90 }, (_, i) => today - 89 + i);
  const end = sql<number>`min(agent_credential.expires_at,coalesce(agent_credential.revoked_at,agent_credential.expires_at),coalesce(agent.disabled_at,agent_credential.expires_at))`;
  const hq = healthQueries(db, now);
  const [
    users, tasks, connections, history, breakdown, recent,
    beatRows, active, [emails], [web], [reminders], [overdueEmails], [events],
    perfRows, metricRows,
  ] = await db.batch([
    db
      .select({ date: bucket(sql`registered_at`).as("date"), count: count.as("count") })
      .from(people)
      .groupBy(sql`1`),
    db
      .select({ date: bucket(sql`created_at`).as("date"), count: count.as("count") })
      .from(task)
      .groupBy(sql`1`),
    db
      .select({
        start: bucket(sql`agent_credential.created_at`).as("start"),
        end: bucket(end).as("end"),
        count: count.as("count"),
      })
      .from(agentCredential)
      .innerJoin(agent, eq(agent.id, agentCredential.agentId))
      .where(sql`${end} > ${(today - 89) * day - 32400000}`)
      .groupBy(sql`1,2`),
    db
      .select({
        start: bucket(sql`started_at`).as("start"),
        end: bucket(sql`ended_at`).as("end"),
        count: count.as("count"),
      })
      .from(connectionHistory)
      .where(sql`ended_at > ${(today - 89) * day - 32400000}`)
      .groupBy(sql`1,2`),
    db
      .select({ name: sql<string>`lower(agent.name)`.as("name"), count: count.as("count") })
      .from(agentCredential)
      .innerJoin(agent, eq(agent.id, agentCredential.agentId))
      .where(
        sql`agent_credential.created_at<=${now.getTime()} AND ${end}>${now.getTime()}`,
      )
      .groupBy(sql`1`),
    db
      .select(logs)
      .from(systemLog)
      .orderBy(desc(systemLog.occurredAt), desc(systemLog.id))
      .limit(3),
    hq.beats,
    hq.active,
    hq.emails,
    hq.web,
    hq.reminders,
    hq.overdueEmails,
    hq.events,
    performanceSummaryQuery(db, now.getTime(), period),
    metricsQuery(db, now.getTime(), period),
  ]);
  const cumulative = (groups: typeof users) =>
    days.map((d) =>
      groups.reduce((sum, g) => sum + (g.date <= d ? g.count : 0), 0),
    );
  const portions = [0, 0, 0, 0];
  for (const row of breakdown) {
    const index = ["codex", "claude code", "gemini cli"].indexOf(row.name);
    portions[index < 0 ? 3 : index] += row.count;
  }
  const intervals = [...connections, ...history];
  const keys = days.map((d) =>
    intervals.reduce(
      (sum, g) => sum + (g.start <= d && g.end > d ? g.count : 0),
      0,
    ),
  );
  keys[89] = portions.reduce((a, b) => a + b, 0);
  return {
    today,
    series: [cumulative(users), cumulative(tasks), keys],
    portions,
    health: formatHealth(beatRows, active, emails, web, reminders, overdueEmails, events, now),
    performance: formatPerformanceSummary(perfRows),
    metrics: metricRows,
    logs: recent,
  };
}

const size = 8;
export async function readPage(db: TaskDatabase, params: URLSearchParams, admin = false) {
  const section = params.get("section") ?? "dashboard";
  if (section === "alerts") return checkAlerts(db);
  if (section === "dashboard") {
    const period=Number(params.get("period"));
    return dashboard(db,new Date(),[7,30,90].includes(period)?period:30);
  }
  const page = Number(params.get("page") ?? 1);
  if (!Number.isInteger(page) || page < 1 || page > 1000000) bad();
  const query = value(params.get("q") ?? "", 128, true);
  const filter = params.get("filter") ?? "";
  const offset = (page - 1) * size;
  const total = sql<number>`count(*) over ()`;
  const search = (columns: SQL) =>
    query ? sql`instr(lower(${columns}),lower(${query}))>0` : undefined;
  const match = (column: SQL) =>
    filter ? sql`${column}=${filter}` : undefined;
  const identity = { id: people.id, name: people.name, email: people.email };
  const person = search(
    sql`admin_user.name || ' ' || admin_user.email || ' ' || admin_user.id`,
  );
  if (section === "users") {
    const now = Date.now();
    const rows = await db
      .select({
        ...identity,
        total,
        date: people.registeredAt,
        role: operator.role,
        reason: userRestriction.reason,
        since: userRestriction.since,
        kind: userRestriction.kind,
        tasks: sql<number>`(select count(*) from task where board_id=board.id)`,
        agents: sql<number>`(select count(*) from agent a join agent_credential c on c.agent_id=a.id where a.board_id=board.id and a.disabled_at is null and c.revoked_at is null and c.created_at<=${now} and c.expires_at>${now})`,
      })
      .from(people)
      .leftJoin(board, eq(board.ownerId, people.id))
      .leftJoin(userRestriction, eq(userRestriction.userId, people.id))
      .leftJoin(operator, eq(operator.userId, people.id))
      .where(and(person, match(sql`coalesce(user_restriction.kind,'active')`)))
      .orderBy(desc(people.registeredAt), asc(people.id))
      .limit(size)
      .offset(offset);
    if (!rows.length) return [];
    const [consents, versions] = await db.batch([
      db
        .select()
        .from(legalAcceptance)
        .where(
          inArray(
            legalAcceptance.userId,
            rows.map((row) => row.id),
          ),
        )
        .orderBy(desc(legalAcceptance.acceptedAt), desc(legalAcceptance.kind)),
      db
        .select({ kind: legalDocument.kind, version: max(legalDocument.version).as("version") })
        .from(legalDocument)
        .groupBy(legalDocument.kind),
    ]);
    return rows.map((row) => {
      const id = loginId(row.email);
      const history = consents.filter((d) => d.userId === row.id);
      return {
        ...row,
        email: id ? "ログインID　" + id : row.email,
        history,
        current:
          versions.length === 2 &&
          versions.every((v) =>
            history.some((h) => h.kind === v.kind && h.version === v.version),
          ),
      };
    });
  }
  if (section === "operators") {
    return db
      .select({
        ...identity,
        total,
        role: operator.role,
        version: operator.grantedAt,
        last: operator.lastAccessedAt,
      })
      .from(operator)
      .innerJoin(people, eq(operator.userId, people.id))
      .where(and(person, match(sql`operator.role`)))
      .orderBy(desc(operator.grantedAt), asc(people.id))
      .limit(size)
      .offset(offset);
  }
  if (section === "logs") {
    const summary = sql`system_log.id || ' ' || code || ' ' || coalesce(actor_id,'') || ' ' || coalesce(target_id,'') || ' ' || date(occurred_at/1000,'unixepoch','+9 hours')`;
    const diagnosticJoin = admin
      ? and(eq(diagnostic.id, systemLog.id), sql`${diagnostic.at} > ${Date.now() - diagnosticLifetime}`)
      : sql`0`;
    const filterWhere = and(
      match(sql`kind`),
      search(sql`${summary} || ' ' || coalesce(operation || ' ' || reason || ' ' || environment || ' ' || release, '')`),
    );
    const countQuery = query
      ? db.select({ n: count }).from(systemLog).leftJoin(diagnostic, diagnosticJoin).where(filterWhere)
      : db.select({ n: count }).from(systemLog).where(match(sql`kind`));
    const pageQuery = db
      .select({ ...logs, available: sql<number>`${diagnostic.id} is not null` })
      .from(systemLog)
      .leftJoin(diagnostic, diagnosticJoin)
      .where(filterWhere)
      .orderBy(desc(systemLog.occurredAt), desc(systemLog.id))
      .limit(size)
      .offset(offset);
    const [[counted], rows] = await db.batch([countQuery, pageQuery]);
    const totalCount = counted?.n ?? 0;
    return rows.map((row) => ({ ...row, total: totalCount }));
  }
  if (section === "announcements") {
    const status = sql<string>`case when ended_at is not null then 'ended' when published_at is null then 'draft' when published_at > ${Date.now()} then 'scheduled' else 'published' end`;
    return db
      .select({
        id: announcement.id,
        total,
        title: announcement.title,
        body: announcement.body,
        category: announcement.category,
        author: people.name,
        date: announcement.updatedAt,
        status,
      })
      .from(announcement)
      .innerJoin(people, eq(people.id, announcement.authorId))
      .where(and(match(status), search(sql`title || ' ' || body`)))
      .orderBy(desc(announcement.updatedAt), desc(announcement.id))
      .limit(size)
      .offset(offset);
  }
  missing();
}
