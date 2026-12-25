import type { Metadata } from "next";
import { homeLaunch } from "@/ui/home-screen";
import { noIndexRobots } from "@/shared/seo";
import { redirect } from "next/navigation";
import { getSession, getTaskDatabase } from "@/lib/auth";
import { consentStatus } from "@/server/legal";
import { boardLaunchTarget, isAllowedAdminNext, isAllowedInviteNext } from "@/shared/routes";
import ConsentPanel from "./panel";
import { startupCompanion } from "../startup-companion";

export const metadata: Metadata = {
  title: "ご利用前の確認 | TAKA",
  robots: noIndexRobots,
};
export default async function Consent({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; launch?: string }>;
}) {
  const { next, launch } = await searchParams;
  const startup = !next && homeLaunch(launch);
  const session = await getSession();
  if (!session) redirect(startup ? "/login" + startup.entry : "/login");
  const resume =
    isAllowedAdminNext(next) || isAllowedInviteNext(next)
      ? next
      : boardLaunchTarget(startup || undefined);
  const documents = await consentStatus(getTaskDatabase(), session.user.id);
  if (documents.every((d) => d.acceptedAt)) redirect(resume);
  return (
    <ConsentPanel
      documents={documents}
      subject={session.user.id}
      email={session.user.email}
      resume={resume}
      startup={startup ? await startupCompanion(startup.entry) : undefined}
    />
  );
}
