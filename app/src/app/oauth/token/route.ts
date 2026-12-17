import { getTaskDatabase } from "@/lib/auth";
import { exchange } from "@/server/oauth/grants";
import {
  authenticateClient,
  body,
  invalid,
  json,
  targetError,
} from "@/server/oauth/protocol";
export async function POST(request: Request) {
  const p = new URLSearchParams((await body(request)) ?? "");
  const error = targetError(p);
  if (error) return invalid(error);
  const client = authenticateClient(p, request.headers.get("authorization"));
  if (!client) return invalid("invalid_client");
  p.set("client_id", client);
  const type = p.get("grant_type");
  if (type !== "authorization_code" && type !== "refresh_token")
    return invalid("unsupported_grant_type");
  const result = await exchange(getTaskDatabase(), p);
  return result ? json(result) : invalid("invalid_grant");
}
