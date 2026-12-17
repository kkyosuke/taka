import { timingSafeEqual } from "node:crypto";
import { getTaskDatabase } from "@/lib/auth";
import { generateDay } from "@/server/schedules/service";
import { jstDate } from "@/server/schedules/clock";
import {
  bad,
  fields,
  parseBody,
  TaskError,
  value,
} from "@/server/tasks/validation";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const secret = process.env.TAKA_CRON_SECRET;
  if (!secret || secret.length < 32) return new Response(null, { status: 503 });
  const expected = Buffer.from("Bearer " + secret);
  const received = Buffer.from(request.headers.get("authorization") ?? "");
  if (
    received.length !== expected.length ||
    !timingSafeEqual(received, expected)
  )
    return new Response(null, { status: 401 });
  try {
    const body = await parseBody(request);
    fields(body, "date");
    const date = value(body.date, 10);
    const now = new Date();
    if (date > jstDate(now)) bad();
    return Response.json(await generateDay(getTaskDatabase(), date, now));
  } catch (error) {
    if (error instanceof TaskError)
      return Response.json({ error: error.message }, { status: error.status });
    return Response.json(
      { error: "子タスクの生成に失敗しました。同じ日付で再実行できます。" },
      { status: 500 },
    );
  }
}
