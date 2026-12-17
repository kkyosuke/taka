import { body, invalid, json, register } from "@/server/oauth/protocol";
export async function POST(request: Request) {
  const raw = await body(request, true);
  if (!raw) return invalid();
  let input;
  try {
    input = JSON.parse(raw);
  } catch {
    return invalid();
  }
  const result = input && register(input);
  return result ? json(result, 201) : invalid("invalid_client_metadata");
}
