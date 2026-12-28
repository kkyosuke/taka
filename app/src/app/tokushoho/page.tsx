import type { Metadata } from "next";
import { legalPageMetadata } from "@/shared/seo";
import {
  REFUND_POLICY_ANCHOR,
  TOKUSHOHO_CONTACT_URL,
  TOKUSHOHO_UPDATED_ON,
  tokushohoRows,
} from "@/shared/tokushoho";

export const metadata: Metadata = legalPageMetadata("tokushoho", false);

export default function TokushohoPage() {
  return (
    <article className="legal-document tokushoho-document">
      <p className="edition">最終更新日　{TOKUSHOHO_UPDATED_ON}</p>
      <h1>特定商取引法に基づく表記</h1>
      <p className="summary">
        タスク管理サービス「TAKA」の有料プラン（Standard・Pro・Apex）に関する特定商取引法に基づく表記および返金ポリシーです。お申し込み前にご確認ください。
      </p>
      <dl className="tokushoho-list">
        {tokushohoRows.map((row) => (
          <div
            key={row.id}
            id={row.id === "cancellation" ? REFUND_POLICY_ANCHOR : row.id}
            className="tokushoho-row"
          >
            <dt>{row.label}</dt>
            <dd>
              {row.lines.map((line, index) => (
                <p key={index}>{line}</p>
              ))}
              {row.id === "contact" && (
                <p>
                  <a href={TOKUSHOHO_CONTACT_URL}>
                    kyosuke.dev のお問い合わせフォームを開く
                  </a>
                </p>
              )}
            </dd>
          </div>
        ))}
      </dl>
      <nav className="legal-links" aria-label="法務ページ">
        <a href="/terms">利用規約</a>
        <a href="/privacy">プライバシーポリシー</a>
        <a href="/tokushoho" aria-current="page">
          特定商取引法に基づく表記
        </a>
        <a href="/">TAKAに戻る</a>
      </nav>
    </article>
  );
}
