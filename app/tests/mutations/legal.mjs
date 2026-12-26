export default {
  files: {
    "pricingTermsV6": "drizzle/0076_plan_pricing_revision.sql",
    "apexLegalV5": "drizzle/0074_apex_legal_revision.sql",
    "billingTermsV4": "drizzle/0067_billing_terms_v4_revision.sql",
    "domainMigrate": "scripts/domain.ts",
    "legal": "src/server/legal.ts",
  },
  cases: [
    ["domainMigrate", "    [\"0076_plan_pricing_revision\", read(\"0076_plan_pricing_revision.sql\")],\n", ""],
    ["pricingTermsV6", "30%OFFの特別割引", "50%OFFの特別割引"],
    ["pricingTermsV6", "Premium：月額1,400円", "Premium：月額500円"],
    ["pricingTermsV6", "変更や解約予約の取り消し後も旧料金と割引", "変更後は新料金"],
    ["domainMigrate", "    [\"0074_apex_legal_revision\", read(\"0074_apex_legal_revision.sql\")],\n", ""],
    ["billingTermsV4", "通常価格 Pro：月額600円（税込）、Premium：月額1,000円（税込）", "Pro：月額300円（税込）、Premium：月額500円（税込）"],
    ["billingTermsV4", "返金には原則として応じられません", "いつでも全額返金します"],
    ["billingTermsV4", "表示用のカードブランド・下4桁・有効期限や請求履歴・請求書情報は必要時にStripe APIから取得", "カード情報は都度取得しません"],
    ["apexLegalV5", "Apex：月額2,000円（税込）", "Apex：月額9,999円（税込）"],
    ["apexLegalV5", "Apex：月額1,000円（税込）", "Apex：月額2,000円（税込）"],
    ["apexLegalV5", "Gemini Live API", "未記載の音声API"],
    ["legal", "lt(prior.version, d.version)", "eq(prior.version, d.version)"],
    ["legal", "input[row.kind] !== row.version", "false"],
  ],
};
