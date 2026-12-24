import { billingEnv, getTaskDatabase } from "@/lib/auth";
import { processStripeWebhook } from "@/server/billing/service";
import { StripeApiError } from "@/server/billing/stripe-client";
import { TaskError } from "@/server/tasks/validation";

export const runtime = "nodejs";

const headers = { "Cache-Control": "private, no-store" };
const MAX_WEBHOOK_BODY_BYTES = 1_048_576;

function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers });
}

export async function POST(request: Request) {
  try {
    const contentLength = Number(request.headers.get("content-length") ?? "0");
    if (Number.isFinite(contentLength) && contentLength > MAX_WEBHOOK_BODY_BYTES) {
      return json({ error: "リクエストが大きすぎます。" }, 413);
    }
    const rawBody = await request.text();
    if (Buffer.byteLength(rawBody, "utf8") > MAX_WEBHOOK_BODY_BYTES) {
      return json({ error: "リクエストが大きすぎます。" }, 413);
    }
    const signature = request.headers.get("stripe-signature");
    const db = getTaskDatabase();
    const result = await processStripeWebhook(
      db,
      rawBody,
      signature,
      billingEnv(),
    );
    return json(result, 200);
  } catch (error) {
    if (error instanceof TaskError) {
      return json({ error: error.message }, error.status);
    }
    if (error instanceof StripeApiError) {
      console.error(
        "Billing webhook Stripe API error",
        error.status,
        error.code ?? "unknown",
      );
      return json({ error: "決済情報の同期に失敗しました。" }, 502);
    }
    console.error(
      "Billing webhook API failed",
      error instanceof Error ? error.name : "Unknown",
    );
    return json({ error: "Webhook の処理に失敗しました。" }, 500);
  }
}
