import type { Metadata } from "next";
import { noIndexRobots } from "@/shared/seo";
import { notFound, redirect } from "next/navigation";
import { getSession, getTaskDatabase } from "@/lib/auth";
import { accepted } from "@/server/legal";
import { inquiryPage, inquiryReplies, ownInquiries, readInquiry, supportPageSize } from "@/server/support/service";
import AccountHeading from "../../heading";

export const metadata: Metadata = {
  title: "お問い合わせ履歴 | TAKA",
  robots: noIndexRobots,
};
const date = new Intl.DateTimeFormat("ja-JP", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Tokyo" });
const base = "/account/support/history";

export default async function InquiryHistory({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await getSession();
  if (!session) redirect("/login");
  const db = getTaskDatabase();
  const userId = session.user.id;
  if (!(await accepted(db, { userId }))) redirect("/consent");
  const { id, page: rawPage } = await searchParams;
  const page = inquiryPage(typeof rawPage === "string" ? rawPage : undefined);
  const pageLink = (number: number) => base + "?page=" + number;
  if (id !== undefined) {
    if (typeof id !== "string") notFound();
    const item = await readInquiry(db, userId, id);
    if (!item) notFound();
    const replies = await inquiryReplies(db, userId, id);
    return <>
      <AccountHeading href={pageLink(page)} back="お問い合わせ履歴に戻る" title={item.subject} id="support-history-heading" />
      <section className="support-panel" aria-labelledby="support-history-heading">
        <p>{date.format(item.receivedAt)}（日本時間）</p>
        <h2>お問い合わせ内容</h2>
        <p className="support-message">{item.body}</p>
        <h2>鷹からの返信</h2>
        {replies.length ? <ol className="support-list">{replies.map(reply =>
          <li key={reply.id}>
            <small>{date.format(reply.sentAt)}（日本時間）</small>
            <p className="support-message">{reply.body}</p>
          </li>,
        )}</ol> : <p>まだ返信はありません。</p>}
      </section>
    </>;
  }
  const entries = await ownInquiries(db, userId, page);
  return <>
    <AccountHeading href="/account/support" back="サポートに問い合わせに戻る" title="お問い合わせ履歴" id="support-history-heading" />
    <section className="support-panel" aria-labelledby="support-history-heading">
      {entries.length ? <ul className="support-list">{entries.slice(0, supportPageSize).map(item =>
        <li key={item.id}>
          <a href={pageLink(page) + "&id=" + encodeURIComponent(item.id)}>{item.subject}</a>
          <small>{date.format(item.receivedAt)}（日本時間）・{item.replied ? "返信あり" : "返信待ち"}</small>
        </li>,
      )}</ul> : <p>このページにお問い合わせはありません。</p>}
      <nav className="support-pages" aria-label="お問い合わせのページ">
        {page > 1 && <a href={pageLink(page - 1)}>← 前のページ</a>}
        <span>{page}ページ</span>
        {page < 500 && entries.length > supportPageSize && <a href={pageLink(page + 1)}>次のページ →</a>}
      </nav>
    </section>
  </>;
}
