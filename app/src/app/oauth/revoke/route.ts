import { getTaskDatabase } from "@/lib/auth";
import { revoke } from "@/server/oauth/grants";
import {
  authenticateClient,
  body,
  invalid,
  invalidClient,
  unique,
} from "@/server/oauth/protocol";
export async function POST(request: Request) {
  const raw = await body(request);
  if (raw === null) return invalid();
  const p = new URLSearchParams(raw);
  if (!unique(p)) return invalid();
  const authHeader = request.headers.get("authorization");
  const id = authenticateClient(p, authHeader);
  if (!id) return invalidClient(authHeader);
  const token = p.get("token");
  if (!token) return invalid();
  await revoke(getTaskDatabase(), id, token);
  return new Response(null, { headers: { "Cache-Control": "no-store" } });
}
