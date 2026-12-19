import { notFound } from "next/navigation";
import { hayateChatTerms, hayateChatTermsEdition } from "@/lib/hayate-chat-terms";

export const metadata = { title: hayateChatTerms.title + " | TAKA" };
export default async function HayateChatTerms({ searchParams }: {
  searchParams: Promise<{ v?: string | string[] }>;
}) {
  const { v } = await searchParams;
  if (Array.isArray(v)) notFound();
  const terms = hayateChatTermsEdition(v);
  if (!terms) notFound();
  return <article className="legal-document">
    <p className="edition">第{terms.version}版</p>
    <h1>{terms.title}</h1>
    <section><h2>送信する情報と目的</h2><p>{terms.scope}</p></section>
    <section><h2>利用の選択</h2><p>{terms.choice}</p></section>
    <section><h2>許可の取り消し</h2><p>{terms.withdrawal}</p></section>
    <nav className="legal-links"><a href="/terms">利用規約</a><a href="/privacy">プライバシーポリシー</a></nav>
  </article>;
}
