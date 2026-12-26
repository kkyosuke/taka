import { getTaskDatabase } from "@/lib/auth";
import { exchange } from "@/server/oauth/grants";
import {
  authenticateClient,
  body,
  invalid,
  invalidClient,
  json,
  targetError,
} from "@/server/oauth/protocol";
export async function POST(request: Request) {
  const raw = await body(request);
  if (raw === null) return invalid();
  const p = new URLSearchParams(raw);
  const error = targetError(p);
  if (error) return invalid(error);
  const authHeader = request.headers.get("authorization");
  const client = authenticateClient(p, authHeader);
  if (!client) return invalidClient(authHeader);
  p.set("client_id", client);
  const type = p.get("grant_type");
  if (type !== "authorization_code" && type !== "refresh_token")
    return invalid("unsupported_grant_type");
  const result = await exchange(getTaskDatabase(), p);
  return result ? json(result) : invalid("invalid_grant");
}
