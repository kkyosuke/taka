import { after } from "next/server";
import { recordHttp } from "@/server/alerts";
import "server-only";
import { authSchema, getTaskDatabase } from "./auth";
import type { Diagnostic } from "@/server/diagnostics";
import { hayateEnv } from "./runtime";
import { recordFailure } from "@/server/admin/service";

const runtimeSchema: "local" | "d1" = authSchema;

// Offload non-critical writes via Next.js after() on Cloudflare D1 so responses do
// not wait on extra D1 round-trips; keep local SQLite inline to avoid file-lock races.
export async function deferWork(work: () => Promise<unknown>) {
  if (runtimeSchema === "local") {
    await work();
    return;
  }
  try {
    after(work);
  } catch {
    void work();
  }
}

// Never persist URLs, request bodies, provider messages or credentials.
export async function report(
  source: Parameters<typeof recordFailure>[1],
  response: Response,
  trace?: Diagnostic,
) {
  const finished = Date.now();
  let db: ReturnType<typeof getTaskDatabase>;
  try {
    db = getTaskDatabase();
  } catch {
    console.error("TAKA_HTTP_COUNTER_FAILED", source);
    return response;
  }
  const writeHttp = async () => {
    try {
      await recordHttp(
        db,
        trace?.operation ?? source,
        response.status,
        trace?.reason ?? (trace?.stage === "board" ? "BOARD_READ_FAILED" : undefined),
      );
    } catch {
      console.error("TAKA_HTTP_COUNTER_FAILED", source);
    }
  };
  if (response.status < 400) {
    await deferWork(writeHttp);
    return response;
  }
  const writeFailure = async () => {
    try {
      const info = trace?.finish(
        response.status,
        (hayateEnv() as { TAKA_STAGE?: string }).TAKA_STAGE,
        finished,
      );
      const id = await recordFailure(db, source, response.status, info);
      if (trace) response.headers.set("X-Taka-Trace", id);
    } catch {
      console.error(
        "Failed to record response status",
        source,
        response.status,
      );
    }
  };
  if (response.status >= 500) {
    await Promise.all([writeHttp(), writeFailure()]);
  } else {
    await writeFailure();
  }
  return response;
}
