import { deliverPush } from "@/server/notifications/push";
import { pushSecret } from "@/lib/runtime";
import { getTaskDatabase, authSchema } from "@/lib/auth";
import { rejectCron } from "@/server/cron";
import { deliverPending } from "@/server/notifications/delivery";
import { notificationMailer } from "@/lib/runtime";

export const runtime = "nodejs";
export async function POST(request: Request) {
  const rejected = rejectCron(request);
  if (rejected) return rejected;
  try {
    const db = getTaskDatabase();
    const counts = await deliverPending(db, {
      origin: new URL(process.env.BETTER_AUTH_URL!).origin,
      authSchema,
      send: notificationMailer(),
    });
    const secret=pushSecret();
    if (secret) await deliverPush(db,secret,new URL(process.env.BETTER_AUTH_URL!).origin);
    return Response.json(counts);
  } catch {
    return Response.json(
      { error: "通知処理の設定と DB を確認してください。" },
      { status: 500 },
    );
  }
}
