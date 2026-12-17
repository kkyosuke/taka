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
