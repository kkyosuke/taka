// Capacity is aggregated per board, not per member, project, task, or uploader.
// No feature entitlements live here. Every board currently receives the free plan.
export type BoardPlan = Readonly<{
  id: "free";
  attachmentStorageLimitBytes: number | null;
}>;

export function resolveBoardPlan(
  attachmentStorageLimitBytes: number | null = null,
): BoardPlan {
  if (
    attachmentStorageLimitBytes !== null &&
    (!Number.isSafeInteger(attachmentStorageLimitBytes) ||
      attachmentStorageLimitBytes < 0)
  )
    throw new RangeError("Invalid attachment storage limit");
  return { id: "free", attachmentStorageLimitBytes };
}

// A future attachment writer must call this using trusted board-wide usage
// and the net byte change at commit time, atomically with its reservation.
// Zero (read/no growth) and negative (release) never consume capacity.
export function allowsAttachmentStorageChange(
  plan: BoardPlan,
  usedBytes: number,
  changeBytes: number,
): boolean {
  if (
    !Number.isSafeInteger(usedBytes) ||
    usedBytes < 0 ||
    !Number.isSafeInteger(changeBytes)
  )
    throw new RangeError("Invalid attachment storage accounting");
  const limit = plan.attachmentStorageLimitBytes;
  return changeBytes <= 0 || limit === null || changeBytes <= limit - usedBytes;
}
