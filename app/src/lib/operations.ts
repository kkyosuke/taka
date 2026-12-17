import "server-only";
import { getTaskDatabase } from "./auth";
import { recordFailure } from "@/server/admin/service";

// Never persist URLs, request bodies, provider messages or credentials.
export async function report(
  source: Parameters<typeof recordFailure>[1],
  response: Response,
) {
  if (response.status >= 400) {
    try {
      await recordFailure(getTaskDatabase(), source, response.status);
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
