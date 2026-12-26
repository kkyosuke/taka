import { hasUnsafeUrlChar } from "@taka/mcp/task-values";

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
export const MAX_JSON_BODY_BYTES = 256 * 1024;
export type ParseBodyOptions = Readonly<{
  maxBytes?: number;
  badMessage?: string;
  tooLargeMessage?: string;
}>;
function tooLarge(message = "リクエストのサイズが大きすぎます。"): never {
  throw new TaskError(413, message);
}
export async function parseBody(
  request: Request,
  body?: string,
  maxBytesOrOptions: number | ParseBodyOptions = MAX_JSON_BODY_BYTES,
): Promise<Input> {
  const options =
    typeof maxBytesOrOptions === "number"
      ? { maxBytes: maxBytesOrOptions }
      : maxBytesOrOptions;
  const maxBytes = options.maxBytes ?? MAX_JSON_BODY_BYTES;
  const rejectBad: () => never = () => bad(options.badMessage);
  const rejectTooLarge: () => never = () => tooLarge(options.tooLargeMessage);
  if (
    !/^application\/json(?:;|$)/i.test(
      request.headers.get("content-type") ?? "",
    )
  )
    rejectBad();
  let raw: unknown;
  if (body === undefined) {
    const length = request.headers.get("content-length");
    if (length !== null) {
      if (!/^\d+$/.test(length)) rejectBad();
      if (Number(length) > maxBytes) rejectTooLarge();
    }
    if (!request.body) rejectBad();
    const reader = request.body.getReader();
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let total = 0;
    let text = "";
    try {
      for (;;) {
        const { done, value: chunk } = await reader.read();
        if (done) break;
        total += chunk.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          rejectTooLarge();
        }
        text += decoder.decode(chunk, { stream: true });
      }
      text += decoder.decode();
      raw = JSON.parse(text);
    } catch (error) {
      if (error instanceof TaskError) throw error;
      rejectBad();
    } finally {
      reader.releaseLock();
    }
  } else {
    try {
      raw = JSON.parse(body);
    } catch {
      rejectBad();
    }
  }
  if (!raw || Array.isArray(raw) || typeof raw !== "object") rejectBad();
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
