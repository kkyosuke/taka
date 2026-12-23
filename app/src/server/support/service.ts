import { and, asc, desc, eq, sql } from "drizzle-orm";
import type { TaskDatabase } from "../db/queries.ts";
import { supportInquiry as inquiry, supportReply as reply } from "../db/schema/support.ts";
import { people } from "../admin/service.ts";
import { fields, value, bad, conflict, forbidden, missing, TaskError, type Input } from "../tasks/validation.ts";

export const subjectLimit = 100;
export const bodyLimit = 3000;
export const supportPageSize = 20;
const maxPage = 500;
const dailyLimit = 5;
const day = 24 * 60 * 60 * 1000;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export async function sendInquiry(db: TaskDatabase, userId: string, input: Input, now = new Date()) {
  fields(input, "id", "subject", "body");
  const id = value(input.id, 36);
  const subject = value(input.subject, subjectLimit);
  if (!uuid.test(id) || /[\r\n\u2028\u2029]/.test(subject)) bad("件名は1行で入力してください。");
  const body = value(input.body, bodyLimit);
  const ms = now.getTime();
  // One write statement serializes concurrent attempts and checks restrictions at commit.
  await db.insert(inquiry).select(sql`SELECT ${userId}, ${id}, ${subject}, ${body}, ${ms}
    WHERE NOT EXISTS (SELECT 1 FROM user_restriction WHERE user_id = ${userId})
      AND (SELECT count(*) FROM support_inquiry WHERE user_id = ${userId} AND received_at > ${ms - day}) < ${dailyLimit}`)
    .onConflictDoNothing({ target: [inquiry.userId, inquiry.id] });
  const [saved] = await db.select({ subject: inquiry.subject, body: inquiry.body }).from(inquiry)
    .where(and(eq(inquiry.userId, userId), eq(inquiry.id, id)));
  if (!saved) throw new TaskError(429, "24時間に送信できるのは5件までです。時間をおいて再度お試しください。");
  if (saved.subject !== subject || saved.body !== body) conflict();
  return { id };
}

export function inquiryPage(raw: string | undefined) {
  const page = raw === undefined ? 1 : Number(raw);
  return Number.isSafeInteger(page) && page >= 1 && page <= maxPage ? page : 1;
}

export async function listInquiries(db: TaskDatabase, page: number) {
  const rows = await db.select({
    userId: inquiry.userId, id: inquiry.id, receivedAt: inquiry.receivedAt,
    subject: inquiry.subject, name: people.name, email: people.email,
  }).from(inquiry).innerJoin(people, eq(people.id, inquiry.userId))
    .orderBy(desc(inquiry.receivedAt), desc(inquiry.userId), desc(inquiry.id))
    .limit(supportPageSize + 1).offset((page - 1) * supportPageSize);
  return { entries: rows.slice(0, supportPageSize), hasNext: page < maxPage && rows.length > supportPageSize };
}

export function readInquiryQuery(db: TaskDatabase, userId: string, id: string) {
  if (userId.length > 128 || !uuid.test(id)) return null;
  return db.select({
    body: inquiry.body, subject: inquiry.subject, receivedAt: inquiry.receivedAt, name: people.name, email: people.email,
  }).from(inquiry).innerJoin(people, eq(people.id, inquiry.userId))
    .where(and(eq(inquiry.userId, userId), eq(inquiry.id, id))).limit(1);
}

export async function readInquiry(db: TaskDatabase, userId: string, id: string) {
  const query = readInquiryQuery(db, userId, id);
  if (!query) return;
  const [row] = await query;
  return row;
}

const maxReplies = 20;
const adminPageSize = 8;
const replied = sql`EXISTS(SELECT 1 FROM support_reply r
  WHERE r.user_id = support_inquiry.user_id AND r.inquiry_id = support_inquiry.id)`;

export function supportInbox(db: TaskDatabase, params: URLSearchParams) {
  const page = inquiryPage(params.get("page") ?? undefined);
  const q = (params.get("q") ?? "").trim().slice(0, 128).toLowerCase();
  const filter = params.get("filter");
  return db.select({
    userId: inquiry.userId, id: inquiry.id, receivedAt: inquiry.receivedAt,
    subject: inquiry.subject, name: people.name,
    replied: replied.mapWith(Boolean), total: sql<number>`count(*) over ()`,
  }).from(inquiry).innerJoin(people, eq(people.id, inquiry.userId))
    .where(and(filter === "replied" ? replied : filter === "open" ? sql`NOT ${replied}` : undefined,
      q ? sql`(instr(lower(${inquiry.subject}), ${q}) > 0 OR instr(lower(${people.name}), ${q}) > 0)` : undefined))
    .orderBy(desc(inquiry.receivedAt), desc(inquiry.userId), desc(inquiry.id))
    .limit(adminPageSize).offset((page - 1) * adminPageSize);
}

export function inquiryReplies(db: TaskDatabase, userId: string, id: string) {
  return db.select({ id: reply.id, body: reply.body, sentAt: reply.sentAt }).from(reply)
    .where(and(eq(reply.userId, userId), eq(reply.inquiryId, id)))
    .orderBy(asc(reply.sentAt), asc(reply.id)).limit(maxReplies);
}

export function ownInquiries(db: TaskDatabase, userId: string, page: number) {
  return db.select({ id: inquiry.id, subject: inquiry.subject, receivedAt: inquiry.receivedAt,
    replied: replied.mapWith(Boolean) }).from(inquiry).where(eq(inquiry.userId, userId))
    .orderBy(desc(inquiry.receivedAt), desc(inquiry.id))
    .limit(supportPageSize + 1).offset((page - 1) * supportPageSize);
}

export async function sendInquiryReply(db: TaskDatabase, authorId: string, input: Input, now = new Date()) {
  fields(input, "action", "userId", "inquiryId", "id", "body");
  const userId = value(input.userId, 128), inquiryId = value(input.inquiryId, 36), id = value(input.id, 36);
  const body = value(input.body, bodyLimit);
  if (!uuid.test(inquiryId) || !uuid.test(id)) bad();
  // Role/restriction, thread existence, limit and idempotency are checked at write time.
  const mayReply = sql`EXISTS (SELECT 1 FROM operator o JOIN admin_user a ON a.id = o.user_id
    WHERE o.user_id = ${authorId} AND o.role = 'admin' AND a.verified = 1
      AND NOT EXISTS (SELECT 1 FROM user_restriction ban WHERE ban.user_id = o.user_id))`;
  const [saved] = await db.insert(reply).select(sql`
    SELECT ${userId}, ${inquiryId}, ${id}, ${authorId}, ${body}, ${now.getTime()}
    WHERE ${mayReply}
      AND EXISTS (SELECT 1 FROM support_inquiry i WHERE i.user_id = ${userId} AND i.id = ${inquiryId})
      AND (SELECT count(*) FROM support_reply r WHERE r.user_id = ${userId} AND r.inquiry_id = ${inquiryId}) < ${maxReplies}
  `).onConflictDoNothing({ target: [reply.userId, reply.inquiryId, reply.id] }).returning({ id: reply.id, sentAt: reply.sentAt });
  if (saved) return saved;
  const [duplicate] = await db.select({ id: reply.id, sentAt: reply.sentAt, body: reply.body }).from(reply)
    .where(and(eq(reply.userId, userId), eq(reply.inquiryId, inquiryId), eq(reply.id, id), eq(reply.authorId, authorId), mayReply));
  if (duplicate) {
    if (duplicate.body !== body) conflict();
    return { id: duplicate.id, sentAt: duplicate.sentAt };
  }
  const [permitted] = await db.select({ id: people.id }).from(people).where(and(eq(people.id, authorId), mayReply));
  if (!permitted) forbidden();
  if (!(await readInquiry(db, userId, inquiryId))) missing();
  throw new TaskError(409, "このお問い合わせにはこれ以上返信できません。");
}
