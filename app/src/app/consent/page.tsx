import { redirect } from "next/navigation";
import { getSession, getTaskDatabase } from "@/lib/auth";
import { consentStatus } from "@/server/legal";
import ConsentPanel from "./panel";
import { startupCompanion } from "../startup-companion";

export const metadata = { title: "ご利用前の確認 | TAKA" };
export default async function Consent({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; launch?: string }>;
}) {
  const { next, launch } = await searchParams;
  const startup = !next && launch === "home";
  const session = await getSession();
  if (!session) redirect(startup ? "/login?launch=home#todo" : "/login");
  const resume =
    typeof next === "string" &&
    /^\/admin(?:\/(?:users|announcements|operators|logs|support))?$/.test(next)
      ? next
      : startup ? "/?launch=home" : "/";
  const documents = await consentStatus(getTaskDatabase(), session.user.id);
  if (documents.every((d) => d.acceptedAt)) redirect(resume);
  return (
    <ConsentPanel
      documents={documents}
      subject={session.user.id}
      email={session.user.email}
      resume={resume}
      startup={startup ? await startupCompanion() : undefined}
    />
  );
}
