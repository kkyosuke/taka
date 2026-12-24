import { createHmac, timingSafeEqual } from "node:crypto";
import type { PaidPlanId } from "../../shared/plans.ts";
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
  priceId: string | null;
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

  let priceId: string | null = null;
  let itemPeriodEnd: number | null = null;
  const items = obj.items as { data?: unknown[] } | undefined;
  const firstItem = Array.isArray(items?.data) ? items.data[0] : undefined;
  if (firstItem && typeof firstItem === "object") {
    const item = firstItem as Record<string, unknown>;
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

  return {
    id,
    customer,
    status: obj.status,
    priceId,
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
    successUrl: string;
    cancelUrl: string;
    boardId: string;
    userId: string;
    planId: PaidPlanId;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const session = await stripeRequest<{ url?: unknown }>(
    config,
    "POST",
    "/v1/checkout/sessions",
    {
      mode: "subscription",
      customer: input.customerId,
      "line_items[0][price]": input.priceId,
      "line_items[0][quantity]": "1",
      success_url: input.successUrl,
      cancel_url: input.cancelUrl,
      client_reference_id: input.boardId,
      locale: "ja",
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
    `/v1/subscriptions/${encodeURIComponent(subscriptionId)}`,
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
