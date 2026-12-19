import { observeJob } from "@/server/health";
import { rejectCron } from "@/server/cron";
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
  const rejected = rejectCron(request);
  if (rejected) return rejected;
  let today = false;
  try {
    const body = await parseBody(request);
    fields(body, "date", "cursor");
    const date = value(body.date, 10);
    const now = new Date();
    if (date > jstDate(now)) bad();
    const cursor = body.cursor === undefined ? undefined : value(body.cursor, 128);
    if (cursor !== undefined && !/^[a-z0-9-]+$/i.test(cursor)) bad();
    today = date === jstDate(now);
    const result = await generateDay(getTaskDatabase(), date, now, cursor);
    if (today) await observeJob(getTaskDatabase, "schedules", result.written, result.failed, {more:result.nextCursor !== null,continuation:cursor !== undefined});
    // Old workers must not report a partial sweep as successful during a rollout.
    if (result.failed || result.nextCursor !== null)
      return Response.json(result, {
        status: 503,
        headers: { "Cache-Control": "no-store" },
      });
    return Response.json({ date, written: result.written });
  } catch (error) {
    if (error instanceof TaskError)
      return Response.json({ error: error.message }, { status: error.status });
    if (today) await observeJob(getTaskDatabase,"schedules",0,1);
    return Response.json(
      { error: "子タスクの生成に失敗しました。同じ日付で再実行できます。" },
      { status: 500 },
    );
  }
}
