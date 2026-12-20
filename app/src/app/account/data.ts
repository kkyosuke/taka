import { headers } from "next/headers";
import { getAuth, getTaskDatabase } from "@/lib/auth";
import { consentHistory } from "@/server/legal";
import { resolveBoardPlan } from "@/server/plans/policy";
import { resolveActor } from "@/server/tasks/identity";
import { getProfileIconRevision } from "@/server/profile-icon";
import { TaskError } from "@/server/tasks/validation";

// Both callers check the current session and consent before reading account data.
export async function accountData(user: {
  id: string;
  name: string;
  email: string;
}) {
  const db = getTaskDatabase();
  const [history, iconRevision] = await Promise.all([consentHistory(db, user.id), getProfileIconRevision(db, user.id)]);
  const keys = await getAuth().api.listPasskeys({ headers: await headers() });
  let boardId: string | undefined;
  try {
    boardId = (await resolveActor(db, null, async () => user.id)).boardId;
  } catch (error) {
    // A board restriction must not block access to account security settings.
    if (!(error instanceof TaskError && error.status === 403)) throw error;
  }
  return {
    boardId,
    email: user.email,
    iconRevision,
    name: user.name,
    plan: resolveBoardPlan(),
    history: history.map(({ kind, version, acceptedAt }) => ({
      kind,
      version,
      acceptedAt: acceptedAt.toLocaleString("ja-JP", {
        timeZone: "Asia/Tokyo",
      }),
    })),
    keys: keys.map(({ id, name, createdAt }) => ({
      id,
      name: name || "パスキー",
      date: new Date(createdAt).toLocaleDateString("ja-JP", {
        timeZone: "Asia/Tokyo",
      }),
    })),
  };
}
