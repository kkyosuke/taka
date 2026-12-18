import type { ExportedHandler } from "@cloudflare/workers-types";

interface Env {
  WEB?: { fetch: typeof fetch };
  TAKA_ORIGIN: string;
  TAKA_CRON_SECRET: string;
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
    if (!notifications && !attachments && controller.cron !== "0 15 * * *")
      throw Error("Unknown cron trigger");
    const endpoint = attachments ? "/api/internal/attachments" : notifications
      ? "/api/internal/notifications"
      : "/api/internal/schedules";
    const send = env.WEB ? env.WEB.fetch.bind(env.WEB) : fetch;
    const response = await send(new URL(endpoint, origin), {
      method: "POST",
      redirect: "manual",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + env.TAKA_CRON_SECRET,
      },
      body: notifications || attachments ? undefined : JSON.stringify({ date }),
    });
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
    const result = (await response.json()) as { date: string; written: number };
    if (result.date !== date || !Number.isSafeInteger(result.written))
      throw Error("Unexpected schedule response");
    console.log("Generated schedule occurrences", date, result.written);
  },
} satisfies ExportedHandler<Env>;
