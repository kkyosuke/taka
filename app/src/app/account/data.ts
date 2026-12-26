import { eq } from "drizzle-orm";
import { headers } from "next/headers";
import { billingEnv, getAuth, getTaskDatabase } from "@/lib/auth";
import { resolveBillingConfig } from "@/server/billing/config";
import { getBoardPlanAndBilling } from "@/server/billing/service";
import { board } from "@/server/db/schema/board";
import { userRestriction } from "@/server/db/schema/operations";
import { consentHistoryQuery } from "@/server/legal";
import { jstMonth, resolveBoardPlan } from "@/server/plans/policy";
import { resolveActor } from "@/server/tasks/identity";
import { profileIconRevisionQuery } from "@/server/profile-icon";
import { TaskError } from "@/server/tasks/validation";

// Both callers check the current session and consent before reading account data.
export async function accountData(user: {
  id: string;
  name: string;
  email: string;
}) {
  const db = getTaskDatabase();
  const requestHeaders = await headers();
  const [[history, [iconRow], [blocked], [existingBoard]], keys] = await Promise.all([
    db.batch([
      consentHistoryQuery(db, user.id),
      profileIconRevisionQuery(db, user.id),
      db
        .select({ userId: userRestriction.userId })
        .from(userRestriction)
        .where(eq(userRestriction.userId, user.id)),
      db
        .select({ boardId: board.id })
        .from(board)
        .where(eq(board.ownerId, user.id)),
    ]),
    getAuth().api.listPasskeys({ headers: requestHeaders }),
  ]);
  const iconRevision = iconRow?.revision ?? null;
  let boardId: string | undefined;
  if (!blocked) {
    if (existingBoard) {
      boardId = existingBoard.boardId;
    } else {
      try {
        boardId = (await resolveActor(db, null, async () => user.id)).boardId;
      } catch (error) {
        // A board restriction must not block access to account security settings.
        if (!(error instanceof TaskError && error.status === 403)) throw error;
      }
    }
  }
  const env = billingEnv();
  const currentMonth = jstMonth();
  const overview = boardId
    ? await getBoardPlanAndBilling(db, boardId, env)
    : {
        plan: resolveBoardPlan("free"),
        usage: {
          attachmentStorageBytes: 0,
          monthlyAiCalls: 0,
          monthlyAiCallsMonth: currentMonth,
          monthlyLiveSeconds: 0,
          monthlyLiveSecondsMonth: currentMonth,
          monthlyScheduledTasks: 0,
          monthlyScheduledTasksMonth: currentMonth,
          activeAgents: 0,
          sharedProjects: 0,
        },
        billing: {
          mode: resolveBillingConfig(env).mode,
          status: null,
          currentPeriodEnd: null,
          cancelAtPeriodEnd: false,
          hasCustomer: false,
          managedByStripe: false,
          usesPreviousPricing: false,
          offer: "regular" as const,
          introEndsAt: null,
        },
      };
  return {
    boardId,
    email: user.email,
    iconRevision,
    name: user.name,
    plan: {
      ...overview.plan,
      usage: overview.usage,
      billing: overview.billing,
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
