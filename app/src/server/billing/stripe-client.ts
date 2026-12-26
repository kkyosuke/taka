import { createHmac, timingSafeEqual } from "node:crypto";
import type {
  BillingInvoice,
  BillingInvoiceLine,
  BillingInvoiceStatus,
  BillingPaymentMethod,
  BillingPortalFlow,
} from "../../shared/billing.ts";
import { formatPlanPriceYen, introMonths, planCatalog, releaseDiscount, type PaidPlanId } from "../../shared/plans.ts";
import { STRIPE_CHECKOUT_REFUND_NOTICE } from "../../shared/tokushoho.ts";
import {
  stripeSubscriptionStatuses,
  type StripeSubscriptionStatus,
} from "../db/schema/plan.ts";
import { TaskError } from "../tasks/validation.ts";
import type { StripeBillingConfig } from "./config.ts";

export type StripeSubscriptionObject = Readonly<{
  id: string;
  customer: string;
  status: StripeSubscriptionStatus;
  itemId: string | null;
  priceId: string | null;
  couponIds: readonly string[];
  hasUnresolvedDiscount?: boolean;
  checkoutOffer?: "intro" | "regular";
  discountEnds?: Readonly<Record<string, number>>;
  createdSec: number | null;
  currentPeriodEndMs: number | null;
  cancelAtPeriodEnd: boolean;
  metadataBoardId: string | null;
}>;

export class StripeApiError extends Error {
  readonly status: number;
  readonly code: string | null;
  constructor(
    status: number,
    message = "Stripe API request failed",
    code: string | null = null,
  ) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const safeStripeCodePattern = /^[a-z0-9_]{1,64}$/i;

function sanitizeStripeErrorCode(value: unknown): string | null {
  return typeof value === "string" && safeStripeCodePattern.test(value)
    ? value
    : null;
}

async function readStripeErrorCode(response: Response): Promise<string | null> {
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel().catch(() => {});
    return "redirect";
  }
  try {
    const parsed = (await response.json()) as {
      error?: { code?: unknown; type?: unknown };
    };
    return (
      sanitizeStripeErrorCode(parsed?.error?.code) ??
      sanitizeStripeErrorCode(parsed?.error?.type)
    );
  } catch {
    return null;
  }
}

async function stripeRequest<T>(
  config: StripeBillingConfig,
  method: "GET" | "POST" | "DELETE",
  path: string,
  params?: Record<string, string | undefined>,
  idempotencyKey?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<T> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${config.secretKey}`,
    Accept: "application/json",
  };
  let body: string | undefined;
  if (params && method === "POST") {
    const form = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined) form.append(key, value);
    }
    body = form.toString();
    headers["Content-Type"] = "application/x-www-form-urlencoded";
  }
  if (idempotencyKey) {
    headers["Idempotency-Key"] = idempotencyKey;
  }
  let response: Response;
  try {
    // Workers rejects redirect:"error" with the current compatibility flags.
    // Never follow a redirect with Stripe credentials; 3xx responses fail below.
    response = await fetchImpl(`${config.apiBase}${path}`, {
      method,
      headers,
      body,
      redirect: "manual",
      signal: AbortSignal.timeout(10000),
    });
  } catch {
    throw new StripeApiError(502, "Stripe との通信に失敗しました。", "network");
  }
  if (!response.ok) {
    const code = await readStripeErrorCode(response);
    throw new StripeApiError(
      response.status,
      `Stripe API returned HTTP ${response.status}`,
      code,
    );
  }
  return (await response.json()) as T;
}

function isStripeSubscriptionStatus(
  value: unknown,
): value is StripeSubscriptionStatus {
  return (
    typeof value === "string" &&
    (stripeSubscriptionStatuses as readonly string[]).includes(value)
  );
}

export function parseStripeSubscription(
  raw: unknown,
): StripeSubscriptionObject | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === "string" ? obj.id : null;
  const customer =
    typeof obj.customer === "string"
      ? obj.customer
      : obj.customer &&
          typeof obj.customer === "object" &&
          typeof (obj.customer as Record<string, unknown>).id === "string"
        ? ((obj.customer as Record<string, unknown>).id as string)
        : null;
  if (!id || !customer || !isStripeSubscriptionStatus(obj.status)) return null;

  let itemId: string | null = null;
  let priceId: string | null = null;
  let itemPeriodEnd: number | null = null;
  const items = obj.items as { data?: unknown[] } | undefined;
  const firstItem = Array.isArray(items?.data) ? items.data[0] : undefined;
  if (firstItem && typeof firstItem === "object") {
    const item = firstItem as Record<string, unknown>;
    if (typeof item.id === "string" && item.id) {
      itemId = item.id;
    }
    if (
      item.price &&
      typeof item.price === "object" &&
      typeof (item.price as Record<string, unknown>).id === "string"
    ) {
      priceId = (item.price as Record<string, unknown>).id as string;
    } else if (typeof item.price === "string") {
      priceId = item.price;
    }
    if (typeof item.current_period_end === "number" && Number.isFinite(item.current_period_end)) {
      itemPeriodEnd = Math.trunc(item.current_period_end) * 1000;
    }
  }

  const topPeriodEnd =
    typeof obj.current_period_end === "number" &&
    Number.isFinite(obj.current_period_end)
      ? Math.trunc(obj.current_period_end) * 1000
      : null;

  const metadata =
    obj.metadata && typeof obj.metadata === "object"
      ? (obj.metadata as Record<string, unknown>)
      : null;
  const metadataBoardId =
    metadata && typeof metadata.board_id === "string" && metadata.board_id
      ? metadata.board_id
      : null;

  const createdSec =
    typeof obj.created === "number" &&
    Number.isFinite(obj.created) &&
    obj.created >= 0
      ? Math.trunc(obj.created)
      : null;

  const couponIds: string[] = [];
  const discountEnds: Record<string, number> = Object.create(null);
  let hasUnresolvedDiscount = false;
  const collectDiscount = (entry: unknown) => {
    if (!entry) return;
    if (typeof entry !== "object") {
      hasUnresolvedDiscount = true;
      return;
    }
    const disc = entry as Record<string, unknown>;
    const extractCouponId = (rawCoupon: unknown): string | null => {
      if (typeof rawCoupon === "string" && rawCoupon) return rawCoupon;
      if (
        rawCoupon &&
        typeof rawCoupon === "object" &&
        typeof (rawCoupon as Record<string, unknown>).id === "string" &&
        (rawCoupon as Record<string, unknown>).id
      ) {
        return (rawCoupon as Record<string, unknown>).id as string;
      }
      return null;
    };
    const source =
      disc.source && typeof disc.source === "object"
        ? (disc.source as Record<string, unknown>)
        : null;
    const couponId =
      extractCouponId(disc.coupon) ?? extractCouponId(source?.coupon);
    if (couponId && typeof disc.end === "number" && Number.isSafeInteger(disc.end) && disc.end > 0) {
      discountEnds[couponId] = disc.end * 1000;
    }
    if (!couponId) hasUnresolvedDiscount = true;
    else if (!couponIds.includes(couponId)) {
      couponIds.push(couponId);
    }
  };
  if (Array.isArray(obj.discounts)) {
    for (const entry of obj.discounts) collectDiscount(entry);
  }
  collectDiscount(obj.discount);

  return {
    id,
    customer,
    status: obj.status,
    itemId,
    priceId,
    couponIds: Object.freeze(couponIds),
    hasUnresolvedDiscount,
    discountEnds,
    checkoutOffer: metadata?.taka_offer === "intro" || metadata?.taka_offer === "regular"
      ? metadata.taka_offer : undefined,
    createdSec,
    currentPeriodEndMs: topPeriodEnd ?? itemPeriodEnd,
    cancelAtPeriodEnd: obj.cancel_at_period_end === true,
    metadataBoardId,
  };
}

function assertSafeRedirectUrl(url: unknown, config: StripeBillingConfig): string {
  if (typeof url !== "string" || !url) {
    throw new TaskError(502, "決済ページの URL を取得できませんでした。");
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new TaskError(502, "決済ページの URL が不正です。");
  }
  const allowedOrigin = new URL(config.apiBase).origin;
  const isHttpsStripe =
    parsed.protocol === "https:" &&
    (parsed.hostname === "checkout.stripe.com" ||
      parsed.hostname === "billing.stripe.com" ||
      parsed.hostname.endsWith(".stripe.com"));
  if (!isHttpsStripe && parsed.origin !== allowedOrigin) {
    throw new TaskError(502, "決済ページの遷移先を確認できませんでした。");
  }
  return parsed.href;
}

function sanitizeStripeExternalUrl(
  url: unknown,
  config: StripeBillingConfig,
): string | null {
  if (typeof url !== "string" || !url) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const allowedOrigin = new URL(config.apiBase).origin;
  const isStripeInvoiceHost =
    parsed.protocol === "https:" &&
    (parsed.hostname === "invoice.stripe.com" ||
      parsed.hostname === "pay.stripe.com" ||
      parsed.hostname === "files.stripe.com" ||
      parsed.hostname.endsWith(".stripe.com"));
  if (!isStripeInvoiceHost && parsed.origin !== allowedOrigin) {
    return null;
  }
  return parsed.href;
}

export async function createStripeCustomer(
  config: StripeBillingConfig,
  input: {
    email: string;
    name: string;
    boardId: string;
    userId: string;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const created = await stripeRequest<{ id?: unknown }>(
    config,
    "POST",
    "/v1/customers",
    {
      email: input.email,
      name: input.name || undefined,
      "metadata[board_id]": input.boardId,
      "metadata[user_id]": input.userId,
    },
    `taka-customer-${input.boardId}`,
    fetchImpl,
  );
  if (typeof created.id !== "string" || !created.id) {
    throw new StripeApiError(502, "Invalid Stripe customer response");
  }
  return created.id;
}

export async function createCheckoutSession(
  config: StripeBillingConfig,
  input: {
    customerId: string;
    priceId: string;
    couponId?: string | null;
    successUrl: string;
    cancelUrl: string;
    boardId: string;
    userId: string;
    planId: PaidPlanId;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const regular = formatPlanPriceYen(planCatalog[input.planId].regularMonthlyPriceYen);
  const terms = input.couponId
    ? `初回${introMonths}か月は${releaseDiscount.percentOff}%OFF、${introMonths + 1}か月目から通常料金${regular}（税込）で自動更新されます。`
    : `再申込は通常料金${regular}（税込）で自動更新されます。`;
  const session = await stripeRequest<{ url?: unknown }>(
    config,
    "POST",
    "/v1/checkout/sessions",
    {
      mode: "subscription",
      customer: input.customerId,
      "line_items[0][price]": input.priceId,
      "line_items[0][quantity]": "1",
      ...(input.couponId
        ? { "discounts[0][coupon]": input.couponId }
        : {}),
      success_url: input.successUrl,
      cancel_url: input.cancelUrl,
      client_reference_id: input.boardId,
      locale: "ja",
      "custom_text[submit][message]": terms + STRIPE_CHECKOUT_REFUND_NOTICE,
      "subscription_data[metadata][taka_offer]": input.couponId ? "intro" : "regular",
      "metadata[board_id]": input.boardId,
      "metadata[user_id]": input.userId,
      "metadata[plan_id]": input.planId,
      "subscription_data[metadata][board_id]": input.boardId,
      "subscription_data[metadata][user_id]": input.userId,
      "subscription_data[metadata][plan_id]": input.planId,
    },
    undefined,
    fetchImpl,
  );
  return assertSafeRedirectUrl(session.url, config);
}

export async function createPortalSession(
  config: StripeBillingConfig,
  input: {
    customerId: string;
    returnUrl: string;
    flow?: BillingPortalFlow;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const session = await stripeRequest<{ url?: unknown }>(
    config,
    "POST",
    "/v1/billing_portal/sessions",
    {
      customer: input.customerId,
      return_url: input.returnUrl,
      configuration: config.portalConfigurationId ?? undefined,
      locale: "ja",
      ...(input.flow === "payment_method_update"
        ? {
            "flow_data[type]": "payment_method_update",
            "flow_data[after_completion][type]": "redirect",
            "flow_data[after_completion][redirect][return_url]": input.returnUrl,
          }
        : {}),
    },
    undefined,
    fetchImpl,
  );
  return assertSafeRedirectUrl(session.url, config);
}

export async function retrieveSubscription(
  config: StripeBillingConfig,
  subscriptionId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<StripeSubscriptionObject> {
  const raw = await stripeRequest<unknown>(
    config,
    "GET",
    `/v1/subscriptions/${encodeURIComponent(subscriptionId)}?expand[]=discounts`,
    undefined,
    undefined,
    fetchImpl,
  );
  const parsed = parseStripeSubscription(raw);
  if (!parsed) {
    throw new StripeApiError(502, "Invalid Stripe subscription response");
  }
  return parsed;
}

export async function listCustomerSubscriptions(
  config: StripeBillingConfig,
  customerId: string,
  limit = 20,
  fetchImpl: typeof fetch = fetch,
): Promise<StripeSubscriptionObject[]> {
  const safeLimit = Math.max(1, Math.min(100, Math.trunc(limit)));
  const raw = await stripeRequest<{ data?: unknown[] }>(
    config,
    "GET",
    `/v1/subscriptions?customer=${encodeURIComponent(customerId)}&status=all&limit=${safeLimit}&expand[]=data.discounts`,
    undefined,
    undefined,
    fetchImpl,
  );
  if (!Array.isArray(raw?.data)) {
    throw new StripeApiError(502, "Invalid Stripe subscription list");
  }
  return raw.data
    .map(parseStripeSubscription)
    .filter(
      (sub): sub is StripeSubscriptionObject =>
        sub !== null && sub.customer === customerId,
    );
}

export async function updateStripeSubscription(
  config: StripeBillingConfig,
  subscriptionId: string,
  input: {
    cancelAtPeriodEnd?: boolean;
    itemId?: string;
    priceId?: string;
    planId?: PaidPlanId;
    couponId?: string | null;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<StripeSubscriptionObject> {
  const params: Record<string, string | undefined> = {};
  if (input.cancelAtPeriodEnd !== undefined) {
    params.cancel_at_period_end = input.cancelAtPeriodEnd ? "true" : "false";
  }
  if (input.itemId && input.priceId) {
    params["items[0][id]"] = input.itemId;
    params["items[0][price]"] = input.priceId;
    params.proration_behavior = "create_prorations";
    if (input.planId) {
      params["metadata[plan_id]"] = input.planId;
    }
    if (input.couponId) {
      params["discounts[0][coupon]"] = input.couponId;
    }
  }
  const raw = await stripeRequest<unknown>(
    config,
    "POST",
    `/v1/subscriptions/${encodeURIComponent(subscriptionId)}`,
    params,
    undefined,
    fetchImpl,
  );
  const parsed = parseStripeSubscription(raw);
  if (!parsed) {
    throw new StripeApiError(502, "Invalid Stripe subscription response");
  }
  return parsed;
}

const allowedInvoiceStatuses = new Set<BillingInvoiceStatus>([
  "paid",
  "open",
  "void",
  "uncollectible",
  "draft",
]);

function unixSecondsToIso(value: unknown): string | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return null;
  }
  return new Date(Math.trunc(value) * 1000).toISOString();
}

function parseStripeInvoiceLine(raw: unknown): BillingInvoiceLine | null {
  if (!raw || typeof raw !== "object") return null;
  const item = raw as Record<string, unknown>;
  const amount =
    typeof item.amount === "number" && Number.isFinite(item.amount)
      ? Math.trunc(item.amount)
      : null;
  if (amount === null) return null;
  const currency =
    typeof item.currency === "string" && item.currency ? item.currency : "jpy";
  const description =
    typeof item.description === "string" && item.description.trim()
      ? item.description.trim()
      : "TAKA プラン利用料";
  const period =
    item.period && typeof item.period === "object"
      ? (item.period as Record<string, unknown>)
      : null;
  return {
    description,
    amount,
    currency,
    periodStart: unixSecondsToIso(period?.start),
    periodEnd: unixSecondsToIso(period?.end),
  };
}

function parseStripeInvoice(
  raw: unknown,
  config: StripeBillingConfig,
): BillingInvoice | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === "string" && obj.id ? obj.id : null;
  const status =
    typeof obj.status === "string" &&
    allowedInvoiceStatuses.has(obj.status as BillingInvoiceStatus)
      ? (obj.status as BillingInvoiceStatus)
      : null;
  if (!id || !status || status === "draft") return null;
  const createdAt = unixSecondsToIso(obj.created);
  if (!createdAt) return null;
  const currency =
    typeof obj.currency === "string" && obj.currency ? obj.currency : "jpy";
  const intField = (value: unknown) =>
    typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : 0;
  let discountAmount: number | null = null;
  if (Array.isArray(obj.total_discount_amounts) && obj.total_discount_amounts.length > 0) {
    let sum = 0;
    for (const entry of obj.total_discount_amounts) {
      if (
        entry &&
        typeof entry === "object" &&
        typeof (entry as Record<string, unknown>).amount === "number" &&
        Number.isFinite((entry as Record<string, unknown>).amount)
      ) {
        const amt = Math.trunc((entry as Record<string, unknown>).amount as number);
        if (amt > 0) sum += amt;
      }
    }
    if (sum > 0) discountAmount = sum;
  }
  let tax: number | null = null;
  if (typeof obj.tax === "number" && Number.isFinite(obj.tax)) {
    tax = Math.trunc(obj.tax);
  } else if (Array.isArray(obj.total_taxes) && obj.total_taxes.length > 0) {
    let sum = 0;
    let found = false;
    for (const entry of obj.total_taxes) {
      if (
        entry &&
        typeof entry === "object" &&
        typeof (entry as Record<string, unknown>).amount === "number" &&
        Number.isFinite((entry as Record<string, unknown>).amount)
      ) {
        sum += Math.trunc((entry as Record<string, unknown>).amount as number);
        found = true;
      }
    }
    if (found) tax = sum;
  }
  const rawLines = (obj.lines as { data?: unknown[] } | undefined)?.data;
  const lines = Array.isArray(rawLines)
    ? rawLines
        .map(parseStripeInvoiceLine)
        .filter((line): line is BillingInvoiceLine => line !== null)
    : [];
  const periodStart =
    unixSecondsToIso(obj.period_start) ?? lines[0]?.periodStart ?? null;
  const periodEnd =
    unixSecondsToIso(obj.period_end) ?? lines[0]?.periodEnd ?? null;
  return {
    id,
    number:
      typeof obj.number === "string" && obj.number.trim()
        ? obj.number.trim()
        : null,
    status,
    currency,
    amountDue: intField(obj.amount_due),
    amountPaid: intField(obj.amount_paid),
    total: intField(obj.total),
    subtotal: intField(obj.subtotal),
    discountAmount,
    tax,
    createdAt,
    periodStart,
    periodEnd,
    hostedInvoiceUrl: sanitizeStripeExternalUrl(obj.hosted_invoice_url, config),
    invoicePdf: sanitizeStripeExternalUrl(obj.invoice_pdf, config),
    lines,
  };
}

export async function listStripeInvoices(
  config: StripeBillingConfig,
  customerId: string,
  limit = 24,
  fetchImpl: typeof fetch = fetch,
): Promise<BillingInvoice[]> {
  const safeLimit = Math.max(1, Math.min(50, Math.trunc(limit)));
  const raw = await stripeRequest<{ data?: unknown[] }>(
    config,
    "GET",
    `/v1/invoices?customer=${encodeURIComponent(customerId)}&limit=${safeLimit}`,
    undefined,
    undefined,
    fetchImpl,
  );
  if (!Array.isArray(raw?.data)) return [];
  return raw.data
    .map((entry) => parseStripeInvoice(entry, config))
    .filter((invoice): invoice is BillingInvoice => invoice !== null);
}

function parsePaymentMethodCard(raw: unknown): BillingPaymentMethod | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const card =
    obj.card && typeof obj.card === "object"
      ? (obj.card as Record<string, unknown>)
      : null;
  if (!card) return null;
  const brand =
    typeof card.brand === "string" && /^[a-z0-9_-]{1,32}$/i.test(card.brand)
      ? card.brand.toLowerCase()
      : null;
  const last4 =
    typeof card.last4 === "string" && /^\d{4}$/.test(card.last4)
      ? card.last4
      : null;
  const expMonth =
    typeof card.exp_month === "number" &&
    Number.isInteger(card.exp_month) &&
    card.exp_month >= 1 &&
    card.exp_month <= 12
      ? card.exp_month
      : null;
  const expYear =
    typeof card.exp_year === "number" &&
    Number.isInteger(card.exp_year) &&
    card.exp_year >= 2000 &&
    card.exp_year <= 2200
      ? card.exp_year
      : null;
  if (!brand || !last4 || expMonth === null || expYear === null) return null;
  return { brand, last4, expMonth, expYear };
}

export async function retrieveDefaultPaymentMethod(
  config: StripeBillingConfig,
  customerId: string,
  subscriptionId: string | null,
  fetchImpl: typeof fetch = fetch,
): Promise<BillingPaymentMethod | null> {
  if (subscriptionId) {
    try {
      const sub = await stripeRequest<{ default_payment_method?: unknown }>(
        config,
        "GET",
        `/v1/subscriptions/${encodeURIComponent(subscriptionId)}?expand[]=default_payment_method`,
        undefined,
        undefined,
        fetchImpl,
      );
      const fromSub = parsePaymentMethodCard(sub?.default_payment_method);
      if (fromSub) return fromSub;
    } catch {
      // Fallback to customer-level payment method below.
    }
  }
  try {
    const customer = await stripeRequest<{
      invoice_settings?: { default_payment_method?: unknown };
    }>(
      config,
      "GET",
      `/v1/customers/${encodeURIComponent(customerId)}?expand[]=invoice_settings.default_payment_method`,
      undefined,
      undefined,
      fetchImpl,
    );
    const fromCustomer = parsePaymentMethodCard(
      customer?.invoice_settings?.default_payment_method,
    );
    if (fromCustomer) return fromCustomer;
  } catch {
    // Fallback to customer card list below.
  }
  try {
    const methods = await stripeRequest<{ data?: unknown[] }>(
      config,
      "GET",
      `/v1/payment_methods?customer=${encodeURIComponent(customerId)}&type=card&limit=1`,
      undefined,
      undefined,
      fetchImpl,
    );
    if (Array.isArray(methods?.data) && methods.data.length > 0) {
      return parsePaymentMethodCard(methods.data[0]);
    }
  } catch {
    return null;
  }
  return null;
}

export async function cancelSubscription(
  config: StripeBillingConfig,
  subscriptionId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  try {
    await stripeRequest<unknown>(
      config,
      "DELETE",
      `/v1/subscriptions/${encodeURIComponent(subscriptionId)}`,
      undefined,
      `taka-cancel-${subscriptionId}`,
      fetchImpl,
    );
  } catch (error) {
    // 404 means the subscription was already deleted/canceled on Stripe.
    if (error instanceof StripeApiError && error.status === 404) return;
    throw error;
  }
}

// Verifies Stripe's `Stripe-Signature` header (`t=<unix>,v1=<hex>,...`) using constant-time comparison.
export function verifyStripeWebhookSignature(
  rawBody: string,
  signatureHeader: string | null | undefined,
  secret: string,
  nowMs = Date.now(),
  toleranceSec = 300,
): boolean {
  if (!signatureHeader || !secret) return false;
  let timestamp: number | null = null;
  const signatures: string[] = [];
  for (const part of signatureHeader.split(",")) {
    const eqIndex = part.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = part.slice(0, eqIndex).trim();
    const val = part.slice(eqIndex + 1).trim();
    if (key === "t" && /^\d+$/.test(val)) {
      timestamp = Number(val);
    } else if (key === "v1" && /^[0-9a-f]{64}$/i.test(val)) {
      signatures.push(val.toLowerCase());
    }
  }
  if (timestamp === null || signatures.length === 0) return false;
  const nowSec = Math.floor(nowMs / 1000);
  if (Math.abs(nowSec - timestamp) > toleranceSec) return false;

  const expected = createHmac("sha256", secret)
    .update(`${timestamp}.${rawBody}`)
    .digest();
  return signatures.some((sig) => {
    const actual = Buffer.from(sig, "hex");
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  });
}
