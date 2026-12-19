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
  if (response.status >= 400) {
    try {
      const info = trace?.finish(response.status, (hayateEnv() as { TAKA_STAGE?: string }).TAKA_STAGE);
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
