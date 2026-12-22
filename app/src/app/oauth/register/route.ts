import {
  body,
  invalid,
  json,
  register,
  type RegistrationRejection,
} from "../../../server/oauth/protocol.ts";

function reject(
  reason: RegistrationRejection | "request_body" | "invalid_json" | "metadata",
  error = "invalid_request",
) {
  console.warn("TAKA_OAUTH_REGISTRATION_REJECTED", reason);
  return invalid(error);
}

export async function POST(request: Request) {
  const raw = await body(request, true);
  if (!raw) return reject("request_body");
  let input;
  try {
    input = JSON.parse(raw);
  } catch {
    return reject("invalid_json");
  }
  if (!input || typeof input !== "object" || Array.isArray(input))
    return reject("metadata", "invalid_client_metadata");
  const result = register(input);
  return result.client
    ? json(result.client, 201)
    : reject(result.reason, result.error);
}
