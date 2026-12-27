import { notFound } from "next/navigation";
import { getTaskDatabase } from "@/lib/auth";
import { documentQuery, editionsQuery, type Kind } from "@/server/legal";

export type LegalPageProps = {
  searchParams: Promise<{ v?: string | string[] }>;
};
export default async function LegalDocument({
  kind,
  searchParams,
}: LegalPageProps & { kind: Kind }) {
  const { v } = await searchParams;
  if (v !== undefined && (typeof v !== "string" || !/^[1-9]\d{0,8}$/.test(v)))
    notFound();
  const db = getTaskDatabase();
  const [[doc], versions] = await db.batch([
    documentQuery(db, kind, v ? Number(v) : undefined),
    editionsQuery(db, kind),
  ]);
  if (!doc) notFound();
  return (
    <article className="legal-document">
      <p className="edition">
        第{doc.version}版　{doc.publishedOn} 公開
      </p>
      <h1>{kind === "terms" ? "利用規約" : "プライバシーポリシー"}</h1>
      {doc.version !== versions[0].version && (
        <p className="error">
          過去の版を表示中です。<a href={"/" + kind}>最新版を読む</a>
        </p>
      )}
      <p className="summary">{doc.summary}</p>
      {doc.body.split("\n\n").map((block) => {
        const [title, ...lines] = block.split("\n");
        return (
          <section key={title}>
            <h2>{title}</h2>
            {lines.map((line, i) => (
              <p key={i}>{line}</p>
            ))}
          </section>
        );
      })}
      <section>
        <h2>お問い合わせ</h2>
        <p>
          TAKA運営者へのご連絡は、
          <a href="https://kyosuke.dev/about#contact">
            kyosuke.dev のお問い合わせフォーム
          </a>
          からお願いします。お問い合わせ内容に「TAKA」とご記入ください。
        </p>
      </section>
      <section>
        <h2>改定履歴</h2>
        {versions.map((row) => (
          <p key={row.version}>
            <a href={`/${kind}?v=${row.version}`}>第{row.version}版</a>　
            {row.publishedOn}
            <br />
            {row.summary}
          </p>
        ))}
      </section>
      <nav className="legal-links">
        <a href="/terms">利用規約</a>
        <a href="/privacy">プライバシーポリシー</a>
        <a href="/tokushoho">特定商取引法に基づく表記</a>
        <a href="/">TAKAに戻る</a>
      </nav>
    </article>
  );
}
