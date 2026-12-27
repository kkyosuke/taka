// Shared billing value types and display formatters (SDK/ORM independent).

export type BillingMode = "stripe" | "direct" | "unavailable";

export const stripeSubscriptionStatuses = [
  "incomplete",
  "incomplete_expired",
  "trialing",
  "active",
  "past_due",
  "canceled",
  "unpaid",
  "paused",
] as const;
export type StripeSubscriptionStatus = (typeof stripeSubscriptionStatuses)[number];

export type BillingOffer = "eligible" | "intro" | "regular" | "continuing";

export type BoardUsage = Readonly<{
  attachmentStorageBytes: number;
  monthlyAiCalls: number;
  monthlyAiCallsMonth: string;
  monthlyLiveSeconds: number;
  monthlyLiveSecondsMonth: string;
  monthlyScheduledTasks: number;
  monthlyScheduledTasksMonth: string;
  activeAgents: number;
  sharedProjects: number;
}>;

export type BoardBillingSummary = Readonly<{
  mode: BillingMode;
  status: StripeSubscriptionStatus | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  hasCustomer: boolean;
  managedByStripe: boolean;
  usesPreviousPricing: boolean;
  offer: BillingOffer;
  introEndsAt: string | null;
}>;

export type BillingPortalFlow = "payment_method_update";

export type BillingInvoiceStatus =
  | "paid"
  | "open"
  | "void"
  | "uncollectible"
  | "draft";

export type BillingPaymentMethod = Readonly<{
  brand: string;
  last4: string;
  expMonth: number;
  expYear: number;
}>;

export type BillingInvoiceLine = Readonly<{
  description: string;
  amount: number;
  currency: string;
  periodStart: string | null;
  periodEnd: string | null;
}>;

export type BillingInvoice = Readonly<{
  id: string;
  number: string | null;
  status: BillingInvoiceStatus;
  currency: string;
  amountDue: number;
  amountPaid: number;
  total: number;
  subtotal: number;
  discountAmount?: number | null;
  tax: number | null;
  createdAt: string;
  periodStart: string | null;
  periodEnd: string | null;
  hostedInvoiceUrl: string | null;
  invoicePdf: string | null;
  lines: readonly BillingInvoiceLine[];
}>;

export type BillingInvoicesResponse = Readonly<{
  mode: BillingMode;
  paymentMethod: BillingPaymentMethod | null;
  invoices: readonly BillingInvoice[];
}>;

const zeroDecimalCurrencies = new Set([
  "bif",
  "clp",
  "djf",
  "gnf",
  "jpy",
  "kmf",
  "krw",
  "mga",
  "pyg",
  "rwf",
  "ugx",
  "vnd",
  "vuv",
  "xaf",
  "xof",
  "xpf",
]);

const cardBrandLabels: Readonly<Record<string, string>> = {
  visa: "Visa",
  mastercard: "Mastercard",
  amex: "American Express",
  jcb: "JCB",
  diners: "Diners Club",
  discover: "Discover",
  unionpay: "UnionPay",
  link: "Link",
};

export function formatCardBrand(brand: string): string {
  const normalized = brand.trim().toLowerCase();
  if (!normalized) return "カード";
  return cardBrandLabels[normalized] ?? brand.toUpperCase();
}

const currencyFormatters = new Map<string, Intl.NumberFormat | null>();
const billingDateFormatter = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  year: "numeric",
  month: "long",
  day: "numeric",
});

export function formatBillingCurrencyAmount(
  amount: number,
  currency: string,
): string {
  const normalized = (currency || "jpy").trim().toLowerCase();
  const isZeroDecimal = zeroDecimalCurrencies.has(normalized);
  const major = isZeroDecimal ? amount : amount / 100;
  let formatter = currencyFormatters.get(normalized);
  if (formatter === undefined) {
    try {
      formatter = new Intl.NumberFormat("ja-JP", {
        style: "currency",
        currency: normalized.toUpperCase(),
        maximumFractionDigits: isZeroDecimal ? 0 : 2,
      });
    } catch {
      formatter = null;
    }
    currencyFormatters.set(normalized, formatter);
  }
  if (formatter) return formatter.format(major);
  return `${major.toLocaleString("ja-JP")} ${normalized.toUpperCase()}`;
}

export function formatBillingDate(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return billingDateFormatter.format(date);
}

export function invoiceStatusLabel(status: BillingInvoiceStatus): string {
  switch (status) {
    case "paid":
      return "支払い済み";
    case "open":
      return "未払い";
    case "void":
      return "無効";
    case "uncollectible":
      return "回収不能";
    case "draft":
      return "下書き";
  }
}
