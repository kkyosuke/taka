import { createHash, timingSafeEqual } from "node:crypto";
const digest = (value: string) => createHash("sha256").update(value).digest();
export function rejectCron(request: Request) {
  const secret = process.env.TAKA_CRON_SECRET;
  if (!secret || secret.length < 32) return new Response(null, { status: 503 });
  if (
    !timingSafeEqual(
      digest(request.headers.get("authorization") ?? ""),
      digest("Bearer " + secret),
    )
  )
    return new Response(null, { status: 401 });
}
