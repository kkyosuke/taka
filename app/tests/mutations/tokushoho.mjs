export default {
  files: {
    "tokushohoPage": "src/app/tokushoho/page.tsx",
    "tokushohoShared": "src/shared/tokushoho.ts",
  },
  cases: [
    ["tokushohoShared", "${introMonths + 1}か月目", "8か月目"],
    ["tokushohoShared", "${introNoticeDays}日前", "7日前"],
    ["tokushohoShared", "\"https://kyosuke.dev/about?service=taka#contact\"", "\"https://kyosuke.dev/about#contact\""],
    ["tokushohoShared", "formatPlanPriceYen(plan.monthlyPriceYen)", "\"¥999／月\""],
    ["tokushohoShared", "formatPlanPriceYen(plan.regularMonthlyPriceYen)", "\"¥999／月\""],
    ["tokushohoShared", "返金には原則として応じられません", "いつでも全額返金します"],
    ["tokushohoShared", "契約期間途中の解約", "契約期間途中の全額返金"],
    ["tokushohoShared", "返金は原則行いません", "いつでも返金します"],
    ["tokushohoShared", "\"返品・キャンセル・解約・返金ポリシー\"", "\"返品・キャンセル・解約について\""],
    ["tokushohoPage", "row.id === \"cancellation\" ? REFUND_POLICY_ANCHOR : row.id", "row.id"],
    ["tokushohoPage", "href=\"/terms\"", "href=\"/missing\""],
    ["tokushohoPage", "href=\"/privacy\"", "href=\"/missing\""],
  ],
};
