import { getTaskDatabase, getAttachmentBucket } from "@/lib/runtime";
import { maintainAttachments } from "@/server/attachments/storage";
import { rejectCron } from "@/server/cron";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const rejected = rejectCron(request);
  if (rejected) return rejected;
  try {
    const counts = await maintainAttachments(getTaskDatabase(), getAttachmentBucket());
    return Response.json(counts);
  } catch {
    return Response.json({ error: "添付の移行・削除処理に失敗しました。" }, { status: 500 });
  }
}
