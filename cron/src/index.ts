import type { ExportedHandler } from "@cloudflare/workers-types";

interface Env {
  WEB?: { fetch: typeof fetch };
  TAKA_ORIGIN: string;
  TAKA_CRON_SECRET: string;
}

const maxSchedulePages = 32;

const nonnegative = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

async function sweepSchedules(date: string, post: (body: string) => Promise<Response>) {
  let cursor: string | undefined;
  let written = 0;
  let failed = 0;
  for (let page = 0; page < maxSchedulePages; page++) {
    const response = await post(JSON.stringify({ date, cursor }));
    if (!response.ok && response.status !== 503)
      throw Error("Schedule request failed (" + response.status + ")");
    const result: unknown = await response.json().catch(() => null);
    if (typeof result !== "object" || !result)
      throw Error("Unexpected schedule response (" + response.status + ")");
    const raw = result as Record<string, unknown>;
    if (raw.date !== date || !nonnegative(raw.written))
      throw Error("Unexpected schedule response");
    // A terminal success keeps the existing wire format. Only a structured
    // partial result may carry progress past an HTTP error.
    if (response.ok) {
      if ("failed" in raw || "nextCursor" in raw)
        throw Error("Unexpected schedule response");
      written += raw.written;
      if (failed) throw Error("Schedule generation failed for " + failed + " schedule(s)");
      console.log("Generated schedule occurrences", date, written);
      return;
    }
    const next = raw.nextCursor;
    if (!nonnegative(raw.failed) ||
        (next !== null && (typeof next !== "string" ||
          !/^[a-z0-9-]{1,128}$/i.test(next) || (cursor !== undefined && next <= cursor))) ||
        (next === null && raw.failed === 0))
      throw Error("Unexpected schedule response (503)");
    written += raw.written;
    failed += raw.failed;
    if (next === null)
      throw Error("Schedule generation failed for " + failed + " schedule(s)");
    cursor = next;
  }
  throw Error("Schedule generation reached its page limit; retry by target date");
}

export default {
  async scheduled(controller, env) {
    const origin = new URL(env.TAKA_ORIGIN);
    if (
      origin.protocol !== "https:" ||
      origin.href !== origin.origin + "/" ||
      !env.TAKA_CRON_SECRET ||
      env.TAKA_CRON_SECRET.length < 32
    )
      throw Error("Invalid cron configuration");
    // Late deliveries and retries still belong to the original JST calendar day.
    const date = new Date(controller.scheduledTime + 9 * 3600000)
      .toISOString()
      .slice(0, 10);
    const notifications = controller.cron === "* * * * *";
    const attachments = controller.cron === "*/5 * * * *";
    const billing = controller.cron === "17 * * * *";
    if (
      !notifications &&
      !attachments &&
      !billing &&
      controller.cron !== "0 15 * * *"
    )
      throw Error("Unknown cron trigger");
    const endpoint = attachments
      ? "/api/internal/attachments"
      : billing
        ? "/api/internal/billing"
        : notifications
          ? "/api/internal/notifications"
          : "/api/internal/schedules";
    const send = env.WEB ? env.WEB.fetch.bind(env.WEB) : fetch;
    const post = (body?: string) => send(new URL(endpoint, origin), {
      method: "POST",
      redirect: "manual",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + env.TAKA_CRON_SECRET,
      },
      body,
    });
    if (!notifications && !attachments && !billing) return sweepSchedules(date, post);
    const response = await post();
    if (!response.ok)
      throw Error(endpoint + " failed (" + response.status + ")");
    if (attachments) {
      const counts = (await response.json()) as Record<string, number>;
      if (!["migrated", "removed", "failed", "remaining"].every(
        (key) => Number.isSafeInteger(counts[key]) && counts[key] >= 0,
      )) throw Error("Unexpected attachment response");
      const { migrated, removed, remaining, failed } = counts;
      if (migrated || removed || remaining || failed)
        console.log("Attachment maintenance", { migrated, removed, remaining, failed });
      if (failed) throw Error("Attachment maintenance failed: " + failed);
      return;
    }
    if (billing) {
      const counts = (await response.json()) as Record<string, number>;
      if (!["checked", "updated", "failed", "remaining"].every(
        (key) => Number.isSafeInteger(counts[key]) && counts[key] >= 0,
      )) throw Error("Unexpected billing response");
      const { checked, updated, remaining, failed } = counts;
      if (checked || updated || remaining || failed)
        console.log("Billing reconcile", { checked, updated, remaining, failed });
      if (failed) throw Error("Billing reconcile failed: " + failed);
      return;
    }
    if (notifications) {
      const counts = (await response.json()) as Record<string, number>;
      if (
        !["sent", "skipped", "retry", "failed"].every(
          (k) => Number.isSafeInteger(counts[k]) && counts[k] >= 0,
        )
      )
        throw Error("Unexpected delivery response");
      if (counts.failed || counts.retry)
        throw Error(
          `Notifications failed: ${counts.failed}, retry: ${counts.retry}`,
        );
      return;
    }
  },
} satisfies ExportedHandler<Env>;
