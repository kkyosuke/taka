import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { planCatalog } from "../../src/shared/plans.ts";
import {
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
      `Proプラン：¥${planCatalog.pro.monthlyPriceYen.toLocaleString("ja-JP")}／月（税込）（リリース記念特典 50% OFF／通常 ¥${planCatalog.pro.regularMonthlyPriceYen.toLocaleString("ja-JP")}／月）`,
    ),
  );
  assert.match(
    priceText,
    new RegExp(
      `Premiumプラン：¥${planCatalog.premium.monthlyPriceYen.toLocaleString("ja-JP")}／月（税込）（リリース記念特典 50% OFF／通常 ¥${planCatalog.premium.regularMonthlyPriceYen.toLocaleString("ja-JP")}／月）`,
    ),
  );
  assert.match(priceText, /消費税込み/);
  assert.match(priceText, /リリース記念特典として通常価格から50%OFFの特別割引（継続適用）/);

  assert.match(byId.paymentMethod.lines.join("\n"), /Stripe Checkout/);
  assert.match(byId.paymentTiming.lines.join("\n"), /継続課金/);
  assert.match(byId.deliveryTiming.lines.join("\n"), /決済完了/);
  const cancelText = byId.cancellation.lines.join("\n");
  assert.match(cancelText, /返金には原則として応じられません/);
  assert.match(cancelText, /Stripe Customer Portal/);
  assert.match(cancelText, /終了日まで/);
});

test("/tokushoho ページはメタデータと法務ナビゲーション・お問い合わせリンクを備える", async () => {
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
  assert.match(source, /href="\/terms"/);
  assert.match(source, /href="\/privacy"/);
  assert.match(source, /href="\/tokushoho"/);
  assert.match(source, /TOKUSHOHO_CONTACT_URL/);
});
