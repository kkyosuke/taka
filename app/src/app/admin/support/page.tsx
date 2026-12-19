import { notFound, redirect } from "next/navigation";
import { getSession, getTaskDatabase } from "@/lib/auth";
import { accepted } from "@/server/legal";
import { identify } from "@/server/admin/service";
import { inquiryPage, listInquiries, readInquiry } from "@/server/support/service";
import { loginId } from "@/lib/login-id";

export const metadata = { title: "taka | お問い合わせ管理" };
const date = new Intl.DateTimeFormat("ja-JP", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Tokyo" });
const sender = (name: string, email: string) => name + "（" + (loginId(email) ?? email) + "）";

export default async function SupportInbox({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await getSession();
  if (!session) redirect("/login");
  const db = getTaskDatabase();
  if (!(await accepted(db, { userId: session.user.id }))) redirect("/consent");
  // Visiting this page does not bootstrap a role; the existing management console owns that flow.
  const operator = await identify(db, session.user.id);
  if (operator?.role !== "admin") notFound();
  const { page: rawPage, sender: ownerId, id } = await searchParams;
  const page = inquiryPage(typeof rawPage === "string" ? rawPage : undefined);
  if (ownerId !== undefined || id !== undefined) {
    if (typeof ownerId !== "string" || typeof id !== "string") notFound();
    const item = await readInquiry(db, ownerId, id);
    if (!item) notFound();
    return (
      <section className="support-panel" aria-labelledby="support-inbox-heading">
        <a href={"/admin/support?page=" + page}>← お問い合わせ一覧</a>
        <h1 id="support-inbox-heading">{item.subject}</h1>
        <p>{date.format(item.receivedAt)}（JST）</p>
        <p>送信者：{sender(item.name, item.email)}</p>
        <h2>お問い合わせ内容</h2>
        <p className="support-message">{item.body}</p>
      </section>
    );
  }
  const result = await listInquiries(db, page);
  return (
    <section className="support-panel" aria-labelledby="support-inbox-heading">
      <a href="/admin">← 管理画面</a>
      <h1 id="support-inbox-heading">お問い合わせ管理</h1>
      <p>新しい順・1ページ20件。本文は各お問い合わせの詳細で確認できます。</p>
      {result.entries.length ? <ul className="support-list">
        {result.entries.map((item) => {
          const params = new URLSearchParams({ sender: item.userId, id: item.id, page: String(page) });
          return <li key={item.userId + ":" + item.id}>
            <a href={"/admin/support?" + params}>{item.subject}</a>
            <small>{date.format(item.receivedAt)}（JST）・{sender(item.name, item.email)}</small>
          </li>;
        })}
      </ul> : <p>このページにお問い合わせはありません。</p>}
      <nav className="support-pages" aria-label="お問い合わせのページ">
        {page > 1 && <a href={"/admin/support?page=" + (page - 1)}>← 前のページ</a>}
        <span>{page}ページ</span>
        {result.hasNext && <a href={"/admin/support?page=" + (page + 1)}>次のページ →</a>}
      </nav>
    </section>
  );
}
