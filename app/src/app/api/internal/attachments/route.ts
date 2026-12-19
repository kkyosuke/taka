import { scheduledCheck } from "@/server/alerts";
import { observeJob } from "@/server/health";
import { getTaskDatabase, getAttachmentBucket } from "@/lib/runtime";
import { maintainAttachments } from "@/server/attachments/storage";
import { rejectCron } from "@/server/cron";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const rejected = rejectCron(request);
  if (rejected) return rejected;
  try {
    const counts = await maintainAttachments(getTaskDatabase(), getAttachmentBucket());
    await observeJob(getTaskDatabase, "attachments", counts.migrated + counts.removed, counts.failed);
    return Response.json(counts);
  } catch {
    await observeJob(getTaskDatabase,"attachments",0,1);
    return Response.json({ error: "添付の移行・削除処理に失敗しました。" }, { status: 500 });
  } finally {
    await scheduledCheck(getTaskDatabase);
  }
}
