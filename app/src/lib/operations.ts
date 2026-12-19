import { recordHttp } from "@/server/alerts";
import "server-only";
import { getTaskDatabase } from "./auth";
import type { Diagnostic } from "@/server/diagnostics";
import { hayateEnv } from "./runtime";
import { recordFailure } from "@/server/admin/service";

// Never persist URLs, request bodies, provider messages or credentials.
export async function report(
  source: Parameters<typeof recordFailure>[1],
  response: Response,
  trace?: Diagnostic,
) {
  const finished=Date.now();
  if (response.status<400 || response.status>=500) {
    try {
      await recordHttp(getTaskDatabase(),trace?.operation??source,response.status,
        trace?.reason??(trace?.stage==="board"?"BOARD_READ_FAILED":undefined));
    } catch { console.error("TAKA_HTTP_COUNTER_FAILED",source); }
  }
  if (response.status >= 400) {
    try {
      const info = trace?.finish(response.status, (hayateEnv() as { TAKA_STAGE?: string }).TAKA_STAGE,finished);
      const id = await recordFailure(getTaskDatabase(), source, response.status, info);
      if (trace) response.headers.set("X-Taka-Trace", id);
    } catch {
      console.error(
        "Failed to record response status",
        source,
        response.status,
      );
    }
  }
  return response;
}
