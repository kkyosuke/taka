import { headers } from "next/headers";
import { billingEnv, getAuth, getTaskDatabase } from "@/lib/auth";
import { resolveBillingConfig } from "@/server/billing/config";
import { getBoardBillingSummary } from "@/server/billing/service";
import { consentHistory } from "@/server/legal";
import { jstMonth, planList, resolveBoardPlan } from "@/server/plans/policy";
import { boardPlanOverview } from "@/server/plans/service";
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
  const env = billingEnv();
  const [overview, billing] = boardId
    ? await Promise.all([
        boardPlanOverview(db, boardId),
        getBoardBillingSummary(db, boardId, env),
      ])
    : [
        {
          plan: resolveBoardPlan("free"),
          usage: {
            attachmentStorageBytes: 0,
            monthlyAiCalls: 0,
            monthlyAiCallsMonth: jstMonth(),
            monthlyScheduledTasks: 0,
            monthlyScheduledTasksMonth: jstMonth(),
            activeAgents: 0,
          },
          updatedAt: null,
          plans: planList,
        },
        {
          mode: resolveBillingConfig(env).mode,
          status: null,
          currentPeriodEnd: null,
          cancelAtPeriodEnd: false,
          hasCustomer: false,
          managedByStripe: false,
        },
      ];
  return {
    boardId,
    email: user.email,
    iconRevision,
    name: user.name,
    plan: {
      ...overview.plan,
      usage: overview.usage,
      billing,
    },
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
