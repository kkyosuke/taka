import { getTaskDatabase } from "@/lib/auth";
import { revoke } from "@/server/oauth/grants";
import { body, invalid, unique } from "@/server/oauth/protocol";
export async function POST(request: Request) {
  const p = new URLSearchParams((await body(request)) ?? "");
  const id = p.get("client_id"),
    token = p.get("token");
  if (!id || !token || !unique(p)) return invalid();
  await revoke(getTaskDatabase(), id, token);
  return new Response(null, { headers: { "Cache-Control": "no-store" } });
}
