import { redirect } from "next/navigation";
import { getSession, getTaskDatabase } from "@/lib/auth";
import { consentStatus } from "@/server/legal";
import ConsentForm from "./form";

export const metadata = { title: "ご利用前の確認 | TAKA" };
export default async function Consent({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  const session = await getSession();
  if (!session) redirect("/login");
  const { next } = await searchParams;
  const resume =
    typeof next === "string" &&
    /^\/admin(?:\/(?:users|announcements|operators|logs))?$/.test(next)
      ? next
      : "/";
  const documents = await consentStatus(getTaskDatabase(), session.user.id);
  if (documents.every((d) => d.acceptedAt)) redirect(resume);
  return (
    <ConsentForm
      documents={documents}
      subject={session.user.id}
      email={session.user.email}
      resume={resume}
    />
  );
}
