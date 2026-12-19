import { redirect } from "next/navigation";
import { getSession, getTaskDatabase } from "@/lib/auth";
import { accepted } from "@/server/legal";
import SupportForm from "./support-form";

export const metadata = { title: "taka | サポートに問い合わせ" };

export default async function Support({ searchParams }: { searchParams: Promise<{ from?: string }> }) {
  const session = await getSession();
  if (!session) redirect("/login");
  if (!(await accepted(getTaskDatabase(), { userId: session.user.id }))) redirect("/consent");
  return (
    <section className="support-panel" aria-labelledby="support-heading">
      <a href={(await searchParams).from === "board" ? "/#account" : "/account"}>← アカウント設定</a>
      <h1 id="support-heading">サポートに問い合わせ</h1>
      <p id="support-privacy">
        お問い合わせは、サポートを担当する鷹の運営者が、アカウント情報とともに閲覧します。
        ボードや担当 AI には共有されません。パスワード、認証コードなどの秘密情報は書かないでください。
      </p>
      <SupportForm />
      <p>添付ファイル、受付メール、画面上での返信には対応していません。</p>
    </section>
  );
}
