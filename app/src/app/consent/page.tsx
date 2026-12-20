import { redirect } from "next/navigation";
import { getSession, getTaskDatabase } from "@/lib/auth";
import { consentStatus } from "@/server/legal";
import ConsentForm from "./form";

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
    /^\/admin(?:\/(?:users|announcements|operators|logs))?$/.test(next)
      ? next
      : startup ? "/?launch=home" : "/";
  const documents = await consentStatus(getTaskDatabase(), session.user.id);
  if (documents.every((d) => d.acceptedAt)) redirect(resume);
  return (
    <>
      <link rel="stylesheet" href="/demo/headermetrics.css" precedence="default" />
      <header className="consent-header" role="banner">
        <div className="consent-header-inner">
          <img src="/brand/icon.svg" alt="" width={34} height={34} />
          <img src="/brand/wordmark.svg" alt="TAKA" width={79} />
        </div>
      </header>
      <div className="consent-content">
        <ConsentForm
          documents={documents}
          subject={session.user.id}
          email={session.user.email}
          resume={resume}
          startup={startup}
        />
      </div>
    </>
  );
}
