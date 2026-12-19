import { and, desc, eq, sql } from "drizzle-orm";
import type { TaskDatabase } from "../db/queries.ts";
import { supportInquiry as inquiry } from "../db/schema/support.ts";
import { people } from "../admin/service.ts";
import { fields, value, bad, conflict, TaskError, type Input } from "../tasks/validation.ts";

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

export async function readInquiry(db: TaskDatabase, userId: string, id: string) {
  if (userId.length > 128 || !uuid.test(id)) return;
  const [row] = await db.select({
    body: inquiry.body, subject: inquiry.subject, receivedAt: inquiry.receivedAt, name: people.name, email: people.email,
  }).from(inquiry).innerJoin(people, eq(people.id, inquiry.userId))
    .where(and(eq(inquiry.userId, userId), eq(inquiry.id, id))).limit(1);
  return row;
}
