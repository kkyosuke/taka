// Single source of truth for the Specified Commercial Transactions Act disclosure (/tokushoho).
// Keep this module free of ORM/SDK dependencies so server, UI, and tests share one definition.

import { formatPlanPriceYen, hasPlanDiscount, introMonths, introNoticeDays, planList, releaseDiscount } from "./plans.ts";

export const TOKUSHOHO_CONTACT_URL =
  "https://kyosuke.dev/about?service=taka#contact";

export const TOKUSHOHO_UPDATED_ON = "2026-12-26";

export const REFUND_POLICY_ANCHOR = "refund-policy";

export const REFUND_POLICY_PATH = `/tokushoho#${REFUND_POLICY_ANCHOR}`;

export const REFUND_POLICY_SUMMARY =
  "デジタルサービスの性質上、決済完了後の返品・キャンセルおよび日割りを含む返金には原則として応じられません（法令により返金が必要な場合や運営者起因の重複課金等を除きます）。";

export const REFUND_POLICY_DETAIL =
  "契約期間途中の解約・未利用期間・更新後の解約手続き・プランの誤選択・退会に伴う返金（日割り精算を含む）は行っておりません。まずは無料プランで動作や使い勝手をご確認のうえお申し込みください。";

export const STRIPE_CHECKOUT_REFUND_NOTICE =
  "デジタルサービスの性質上、決済完了後のキャンセルおよび日割りを含む返金は原則行いません（法令により必要な場合・運営者起因の重複課金等を除く）。解約はいつでも手続きでき、現在の請求期間終了までご利用いただけます。";

export type TokushohoRowId =
  | "seller"
  | "manager"
  | "address"
  | "phone"
  | "contact"
  | "price"
  | "extraFees"
  | "paymentMethod"
  | "paymentTiming"
  | "deliveryTiming"
  | "cancellation"
  | "environment";

export type TokushohoRow = Readonly<{
  id: TokushohoRowId;
  label: string;
  lines: readonly string[];
}>;

const planPriceLines: readonly string[] = Object.freeze([
  ...planList.map((plan) =>
    plan.monthlyPriceYen <= 0
      ? `${plan.name}プラン：無料（¥0／月）`
      : hasPlanDiscount(plan) && plan.discount
        ? `${plan.name}プラン：${formatPlanPriceYen(plan.monthlyPriceYen)}（税込）（初回${introMonths}か月 ${plan.discount.shortLabel}／通常 ${formatPlanPriceYen(plan.regularMonthlyPriceYen)}）`
        : `${plan.name}プラン：${formatPlanPriceYen(plan.monthlyPriceYen)}（税込）`,
  ),
  `表示価格はすべて消費税込みの月額料金です。ボードごとの初回有料契約から${introMonths}か月間は通常価格の${releaseDiscount.percentOff}%OFF、${introMonths + 1}か月目から通常料金で自動更新されます。割引終了の${introNoticeDays}日前にメールでお知らせします。各プランの利用上限はログイン後の「プラン」画面に表示します。`,
  "有料プラン間の変更や解約予約の取り消しで割引期間は延長されません。従来の継続割引は契約中の料金表とともに維持されます。解約成立後の再申込には通常料金が適用されます。",
]);

export const tokushohoRows: readonly TokushohoRow[] = Object.freeze([
  Object.freeze({
    id: "seller",
    label: "販売業者",
    lines: Object.freeze(["TAKA運営者"]),
  }),
  Object.freeze({
    id: "manager",
    label: "運営統括責任者",
    lines: Object.freeze(["ご請求いただいた場合に遅滞なく開示いたします。"]),
  }),
  Object.freeze({
    id: "address",
    label: "所在地",
    lines: Object.freeze(["ご請求いただいた場合に遅滞なく開示いたします。"]),
  }),
  Object.freeze({
    id: "phone",
    label: "電話番号",
    lines: Object.freeze(["ご請求いただいた場合に遅滞なく開示いたします。"]),
  }),
  Object.freeze({
    id: "contact",
    label: "メールアドレス・お問い合わせ窓口",
    lines: Object.freeze([
      "メールアドレスはご請求いただいた場合に遅滞なく開示いたします。",
      "お問い合わせは kyosuke.dev のお問い合わせフォーム、またはログイン後のアプリ内「サポートに問い合わせ」からご連絡ください（お問い合わせ内容に「TAKA」とご記入ください）。",
    ]),
  }),
  Object.freeze({
    id: "price",
    label: "販売価格（利用料金）",
    lines: planPriceLines,
  }),
  Object.freeze({
    id: "extraFees",
    label: "販売価格以外に発生する費用",
    lines: Object.freeze([
      "インターネット接続料金、通信料金、パケット通信料等は利用者のご負担となります。",
    ]),
  }),
  Object.freeze({
    id: "paymentMethod",
    label: "支払方法",
    lines: Object.freeze([
      "クレジットカード決済（Stripe 社の決済サービス「Stripe Checkout」を利用します。対応するカードブランドは決済画面に表示されます）。",
    ]),
  }),
  Object.freeze({
    id: "paymentTiming",
    label: "支払時期",
    lines: Object.freeze([
      "初回のお申し込み手続き完了時に当月分が決済されます。以降は毎月同じ日（該当日がない月は月末）に自動で継続課金されます。",
    ]),
  }),
  Object.freeze({
    id: "deliveryTiming",
    label: "役務の提供時期",
    lines: Object.freeze([
      "決済完了の確認後、ただちに有料プランの利用上限が対象ボードへ反映されます。",
    ]),
  }),
  Object.freeze({
    id: "cancellation",
    label: "返品・キャンセル・解約・返金ポリシー",
    lines: Object.freeze([
      REFUND_POLICY_SUMMARY,
      REFUND_POLICY_DETAIL,
      "定期課金の解約は、ログイン後のプラン・お支払い画面（または Stripe Customer Portal）からいつでも手続きできます。解約手続き後も現在の請求期間の終了日までは有料プランをご利用いただけ、期間終了後に無料プランへ自動移行します。次回更新日の前日までに解約を完了された場合、次回以降の請求は発生しません。",
      "解約やダウングレードにより既存データが無料プランの上限を超えている場合でも、既存データの閲覧・削除・停止は継続でき、上限未満になるまで新規追加のみが制限されます。",
    ]),
  }),
  Object.freeze({
    id: "environment",
    label: "動作環境",
    lines: Object.freeze([
      "最新版の主要 Web ブラウザ（Chrome、Safari、Edge、Firefox 等）およびインターネット接続環境。",
    ]),
  }),
]);
