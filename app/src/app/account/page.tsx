import type { Metadata } from "next";
import { noIndexRobots } from "@/shared/seo";
import { consentStatus } from "@/server/legal";
import ConsentPanel from "../consent/panel";
import { redirect } from "next/navigation";
import { getSession, getTaskDatabase } from "@/lib/auth";
import Settings from "./settings";
import { accountData } from "./data";

export const metadata: Metadata = {
  title: "アカウント設定 | TAKA",
  robots: noIndexRobots,
};

export default async function Account() {
  const session = await getSession();
  if (!session) redirect("/login");
  const db = getTaskDatabase();
  const documents = await consentStatus(db, session.user.id);
  if (documents.some((d) => !d.acceptedAt))
    return (
      <ConsentPanel
        documents={documents}
        email={session.user.email}
        subject={session.user.id}
      />
    );
  return <Settings {...await accountData(session.user)} />;
}
