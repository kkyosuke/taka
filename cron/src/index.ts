import type { ExportedHandler } from "@cloudflare/workers-types";

interface Env {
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
    const response = await fetch(new URL("/api/internal/schedules", origin), {
      method: "POST",
      redirect: "manual",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + env.TAKA_CRON_SECRET,
      },
      body: JSON.stringify({ date }),
    });
    if (!response.ok)
      throw Error("Schedule generation failed (" + response.status + ")");
    const result = (await response.json()) as { date: string; written: number };
    if (result.date !== date || !Number.isSafeInteger(result.written))
      throw Error("Unexpected schedule response");
    console.log("Generated schedule occurrences", date, result.written);
  },
} satisfies ExportedHandler<Env>;
