import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { planCatalog } from "../../src/shared/plans.ts";
import {
  REFUND_POLICY_ANCHOR,
  REFUND_POLICY_DETAIL,
  REFUND_POLICY_PATH,
  REFUND_POLICY_SUMMARY,
  STRIPE_CHECKOUT_REFUND_NOTICE,
  TOKUSHOHO_CONTACT_URL,
  TOKUSHOHO_UPDATED_ON,
  tokushohoRows,
} from "../../src/shared/tokushoho.ts";

test("特定商取引法に基づく表記の必須12項目が揃い、販売価格が plans.ts の正本と一致する", () => {
  assert.match(TOKUSHOHO_UPDATED_ON, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(
    TOKUSHOHO_CONTACT_URL,
    "https://kyosuke.dev/about?service=taka#contact",
  );
  assert.equal(REFUND_POLICY_ANCHOR, "refund-policy");
  assert.equal(REFUND_POLICY_PATH, "/tokushoho#refund-policy");

  const ids = tokushohoRows.map((row) => row.id);
  assert.deepEqual(ids, [
    "seller",
    "manager",
    "address",
    "phone",
    "contact",
    "price",
    "extraFees",
    "paymentMethod",
    "paymentTiming",
    "deliveryTiming",
    "cancellation",
    "environment",
  ]);

  const byId = Object.fromEntries(tokushohoRows.map((row) => [row.id, row]));
  assert.equal(byId.seller.lines[0], "TAKA運営者");
  for (const key of ["manager", "address", "phone"] as const) {
    assert.match(byId[key].lines.join("\n"), /遅滞なく開示/);
  }
  assert.match(byId.contact.lines.join("\n"), /遅滞なく開示/);
  assert.match(byId.contact.lines.join("\n"), /kyosuke\.dev/);

  const priceText = byId.price.lines.join("\n");
  assert.match(priceText, /無料プラン：無料（¥0／月）/);
  assert.match(
    priceText,
    new RegExp(
      `Standardプラン：¥${planCatalog.standard.monthlyPriceYen.toLocaleString("ja-JP")}／月（税込）（初回6か月 30% OFF／通常 ¥${planCatalog.standard.regularMonthlyPriceYen.toLocaleString("ja-JP")}／月）`,
    ),
  );
  assert.match(
    priceText,
    new RegExp(
      `Proプラン：¥${planCatalog.pro.monthlyPriceYen.toLocaleString("ja-JP")}／月（税込）（初回6か月 30% OFF／通常 ¥${planCatalog.pro.regularMonthlyPriceYen.toLocaleString("ja-JP")}／月）`,
    ),
  );
  assert.match(
    priceText,
    new RegExp(
      `Apexプラン：¥${planCatalog.apex.monthlyPriceYen.toLocaleString("ja-JP")}／月（税込）（初回6か月 30% OFF／通常 ¥${planCatalog.apex.regularMonthlyPriceYen.toLocaleString("ja-JP")}／月）`,
    ),
  );
  assert.match(priceText, /消費税込み/);
  assert.match(priceText, /初回有料契約から6か月間は通常価格の30%OFF、7か月目から通常料金/);
  assert.match(priceText, /割引終了の30日前/);
  assert.match(priceText, /再申込には通常料金/);

  assert.match(byId.paymentMethod.lines.join("\n"), /Stripe Checkout/);
  assert.match(byId.paymentTiming.lines.join("\n"), /継続課金/);
  assert.match(byId.deliveryTiming.lines.join("\n"), /決済完了/);
  assert.equal(byId.cancellation.label, "返品・キャンセル・解約・返金ポリシー");
  const cancelText = byId.cancellation.lines.join("\n");
  assert.ok(cancelText.includes(REFUND_POLICY_SUMMARY));
  assert.ok(cancelText.includes(REFUND_POLICY_DETAIL));
  assert.match(cancelText, /返金には原則として応じられません/);
  assert.match(cancelText, /契約期間途中の解約/);
  assert.match(cancelText, /未利用期間/);
  assert.match(cancelText, /退会/);
  assert.match(cancelText, /無料プラン/);
  assert.match(cancelText, /Stripe Customer Portal/);
  assert.match(cancelText, /終了日まで/);
  assert.match(STRIPE_CHECKOUT_REFUND_NOTICE, /返金は原則行いません/);
  assert.ok(
    STRIPE_CHECKOUT_REFUND_NOTICE.length > 0 &&
      STRIPE_CHECKOUT_REFUND_NOTICE.length <= 1200,
  );
});

test("/tokushoho ページはメタデータと法務ナビゲーション・返金ポリシーアンカー・お問い合わせリンクを備える", async () => {
  const { legalPageMetadata } = await import("../../src/shared/seo.ts");
  assert.equal(
    legalPageMetadata("tokushoho", false).title,
    "特定商取引法に基づく表記 | TAKA",
  );
  const source = readFileSync(
    new URL("../../src/app/tokushoho/page.tsx", import.meta.url),
    "utf8",
  );
  assert.match(source, /export const metadata\s*:\s*Metadata\s*=\s*legalPageMetadata\("tokushoho",\s*false\)/);
  assert.match(source, /row\.id === "cancellation" \? REFUND_POLICY_ANCHOR : row\.id/);
  assert.match(source, /href="\/terms"/);
  assert.match(source, /href="\/privacy"/);
  assert.match(source, /href="\/tokushoho"/);
  assert.match(source, /TOKUSHOHO_CONTACT_URL/);
});
