import { getTaskDatabase } from "@/lib/auth";
import { revoke } from "@/server/oauth/grants";
import {
  authenticateClient,
  body,
  invalid,
  unique,
} from "@/server/oauth/protocol";
export async function POST(request: Request) {
  const p = new URLSearchParams((await body(request)) ?? "");
  const id = authenticateClient(p, request.headers.get("authorization")),
    token = p.get("token");
  if (!id || !token || !unique(p)) return invalid();
  await revoke(getTaskDatabase(), id, token);
  return new Response(null, { headers: { "Cache-Control": "no-store" } });
}
