import type { Metadata } from "next";
import { noIndexRobots } from "@/shared/seo";
import { redirect } from "next/navigation";
import { getSession, getTaskDatabase } from "@/lib/auth";
import { accepted } from "@/server/legal";
import AccountHeading from "../heading";
import SupportForm from "./support-form";

export const metadata: Metadata = {
  title: "taka | サポートに問い合わせ",
  robots: noIndexRobots,
};

export default async function Support({ searchParams }: { searchParams: Promise<{ from?: string }> }) {
  const session = await getSession();
  if (!session) redirect("/login");
  if (!(await accepted(getTaskDatabase(), { userId: session.user.id }))) redirect("/consent");
  if ((await searchParams).from === "board") redirect("/app#support");
  return (
    <>
      <AccountHeading href="/account" back="アカウント設定に戻る" title="サポートに問い合わせ" id="support-heading" />
      <section className="account-section support-content" aria-labelledby="support-heading">
        <SupportForm />
      </section>
    </>
  );
}
