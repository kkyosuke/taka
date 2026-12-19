import { consentStatus, consentHistory } from "@/server/legal";
import ConsentForm from "../consent/form";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getAuth, getSession, getTaskDatabase } from "@/lib/auth";
import Settings from "./settings";
import { resolveBoardPlan } from "@/server/plans/policy";
import { intakeAdvisor } from "@/lib/runtime";
import { resolveActor } from "@/server/tasks/identity";
import { TaskError } from "@/server/tasks/validation";

export default async function Account() {
  const session = await getSession();
  if (!session) redirect("/login");
  const db = getTaskDatabase();
  const documents = await consentStatus(db, session.user.id);
  if (documents.some((d) => !d.acceptedAt))
    return (
      <ConsentForm
        documents={documents}
        email={session.user.email}
        subject={session.user.id}
      />
    );
  const history = await consentHistory(db, session.user.id);
  const keys = await getAuth().api.listPasskeys({ headers: await headers() });
  let geminiBoardId: string | undefined;
  if (intakeAdvisor()) {
    try {
      geminiBoardId = (await resolveActor(db, null, async () => session.user.id)).boardId;
    } catch (error) {
      // A board restriction must not block access to account security settings.
      if (!(error instanceof TaskError && error.status === 403)) throw error;
    }
  }
  return (
    <Settings
      geminiBoardId={geminiBoardId}
      email={session.user.email}
      plan={resolveBoardPlan()}
      name={session.user.name}
      history={history.map((d) => ({
        ...d,
        acceptedAt: d.acceptedAt.toLocaleString("ja-JP", {
          timeZone: "Asia/Tokyo",
        }),
      }))}
      keys={keys.map(({ id, name, createdAt }) => ({
        id,
        name: name || "パスキー",
        date: new Date(createdAt).toLocaleDateString("ja-JP", {
          timeZone: "Asia/Tokyo",
        }),
      }))}
    />
  );
}
