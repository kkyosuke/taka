export class TaskError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
export function bad(message = "入力内容を確認してください。"): never {
  throw new TaskError(400, message);
}
export function missing(): never {
  throw new TaskError(404, "対象が見つかりません。");
}
export function forbidden(): never {
  throw new TaskError(403, "この操作は許可されていません。");
}
export function conflict(): never {
  throw new TaskError(
    409,
    "すでに更新されています。最新の状態を確認してください。",
  );
}

export type Input = Record<string, unknown>;
export function fields(input: Input, ...names: string[]) {
  if (Object.keys(input).some((k) => !names.includes(k))) bad();
}
export function value(raw: unknown, max: number, optional = false) {
  if (
    typeof raw !== "string" ||
    raw.length > max ||
    raw.includes("\0") ||
    (!optional && !raw.trim())
  )
    bad();
  return raw.trim();
}
function hasUnsafeUrlChar(text: string) {
  if (/[\s\\]/.test(text)) return true;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}
export function artifact(raw: unknown) {
  if (raw == null) return null;
  const text = value(raw, 2048);
  if (hasUnsafeUrlChar(text) || !/^https:\/\/[^\s\\/?#]/.test(text))
    bad("成果物には HTTPS の URL を指定してください。");
  const url = URL.parse(text);
  if (!url || url.protocol !== "https:" || url.username || url.password)
    bad("成果物には HTTPS の URL を指定してください。");
  return url.href;
}
export async function parseBody(request: Request, body?: string): Promise<Input> {
  if (
    !/^application\/json(?:;|$)/i.test(
      request.headers.get("content-type") ?? "",
    )
  )
    bad();
  let raw: unknown;
  try {
    raw = body === undefined ? await request.json() : JSON.parse(body);
  } catch {
    bad();
  }
  if (!raw || Array.isArray(raw) || typeof raw !== "object") bad();
  return raw as Input;
}

// Only return a status across transport boundaries. Drizzle errors may include private data.
export function taskErrorStatus(error: unknown): number {
  if (error instanceof TaskError) return error.status;
  const cause =
    error instanceof Error ? String(error.cause ?? error.message) : "";
  if (cause.includes("invalid task link") || cause.includes("cyclic task link"))
    return 400;
  return cause.includes("invalid task transition") ||
    cause.includes("invalid typed reply") ||
    cause.includes("result review required") ||
    cause.includes("invalid duplicate group") ||
    cause.includes("invalid followup proposal") ||
    cause.includes("UNIQUE constraint failed")
    ? 409
    : 500;
}
