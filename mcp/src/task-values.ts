// Shared by storage and API schemas. Keep this module free of SDK and ORM imports.
export const statuses = ["pending", "in_progress", "waiting_for_input", "completed", "cancelled"] as const;
// Also defines the ordering in task lists.
export const priorities = ["urgent", "high", "normal", "low"] as const;
export const questionTypes = ["review", "choice", "text", "permission"] as const;
export const reviewDecisions = ["approve", "request_changes"] as const;
export const permissionDecisions = ["allow", "deny"] as const;

export function hasUnsafeUrlChar(text: string): boolean {
  if (/[\s\\]/.test(text)) return true;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

const JST_OFFSET_MS = 9 * 3_600_000;
const DATE_ONLY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_TIME_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})?$/;

function isRealCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const check = new Date(Date.UTC(year, month - 1, day));
  return check.getUTCFullYear() === year && check.getUTCMonth() === month - 1 && check.getUTCDate() === day;
}

// Accepts:
// - JST date only: YYYY-MM-DD (interpreted as 00:00 JST)
// - JST local datetime: YYYY-MM-DDTHH:MM[:SS[.sss]] or space-separated (interpreted as +09:00)
// - ISO 8601 datetime with explicit offset or Z
export function parseTaskStartAt(raw: string): number | null {
  if (typeof raw !== "string") return null;
  const dateOnly = DATE_ONLY_PATTERN.exec(raw);
  if (dateOnly) {
    const year = Number(dateOnly[1]);
    const month = Number(dateOnly[2]);
    const day = Number(dateOnly[3]);
    if (!isRealCalendarDate(year, month, day)) return null;
    const utcMs = Date.UTC(year, month - 1, day) - JST_OFFSET_MS;
    return Number.isSafeInteger(utcMs) && utcMs >= 0 ? utcMs : null;
  }
  const match = DATE_TIME_PATTERN.exec(raw);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] === undefined ? 0 : Number(match[6]);
  const milli = match[7] === undefined ? 0 : Number(match[7].padEnd(3, "0"));
  if (
    !isRealCalendarDate(year, month, day) ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59 ||
    second < 0 ||
    second > 59
  ) {
    return null;
  }
  let offsetMinutes = 9 * 60;
  const tz = match[8];
  if (tz === "Z") {
    offsetMinutes = 0;
  } else if (tz) {
    const sign = tz[0] === "-" ? -1 : 1;
    const offH = Number(tz.slice(1, 3));
    const offM = Number(tz.slice(4, 6));
    if (offH > 23 || offM > 59) return null;
    offsetMinutes = sign * (offH * 60 + offM);
  }
  const utcMs =
    Date.UTC(year, month - 1, day, hour, minute, second, milli) - offsetMinutes * 60_000;
  return Number.isSafeInteger(utcMs) && utcMs >= 0 ? utcMs : null;
}

export function isValidTaskStartAt(raw: string): boolean {
  return parseTaskStartAt(raw) !== null;
}

export function taskStartAtJstDate(ms: number): string {
  return new Date(ms + JST_OFFSET_MS).toISOString().slice(0, 10);
}

export function formatTaskStartAtJstParts(
  value: Date | string | number | null | undefined,
): { date: string; time: string } {
  let ms = NaN;
  if (value instanceof Date) ms = value.getTime();
  else if (typeof value === "number") ms = value;
  else if (typeof value === "string" && value) {
    ms = parseTaskStartAt(value) ?? Date.parse(value);
  }
  if (!Number.isFinite(ms)) return { date: "", time: "" };
  const iso = new Date(ms + JST_OFFSET_MS).toISOString();
  return { date: iso.slice(0, 10), time: iso.slice(11, 16) };
}

export function composeTaskStartAt(
  date: string,
  time = "",
): { value: string | null; error?: string } {
  const d = typeof date === "string" ? date.trim() : "";
  const t = typeof time === "string" ? time.trim() : "";
  if (!d && !t) return { value: null };
  if (!d) return { value: null, error: "開始時刻を指定する場合は開始日も入力してください。" };
  if (t && !/^\d{2}:\d{2}$/.test(t)) {
    return { value: null, error: "開始時刻を正しく入力してください。" };
  }
  const combined = `${d}T${t || "00:00"}:00+09:00`;
  if (parseTaskStartAt(combined) === null) {
    return { value: null, error: "開始日時を正しく入力してください。" };
  }
  return { value: combined };
}

export function validateStartAtAgainstDueOn(
  startAtMs: number | null | undefined,
  dueOn: string | null | undefined,
): string | null {
  if (startAtMs == null || !Number.isFinite(startAtMs) || !dueOn) return null;
  if (taskStartAtJstDate(startAtMs) > dueOn) {
    return "開始日時は期限日（日本時間）以前を指定してください。";
  }
  return null;
}

export function effectiveTaskStartMs(t: {
  scheduledAt?: Date | string | null;
  stepStartAt?: Date | string | null;
  startAt?: Date | string | null;
}): number {
  const toMs = (v: Date | string | null | undefined) => {
    if (v instanceof Date) return Number.isFinite(v.getTime()) ? v.getTime() : -Infinity;
    if (typeof v === "string" && v) {
      const parsed = Date.parse(v);
      return Number.isFinite(parsed) ? parsed : -Infinity;
    }
    return -Infinity;
  };
  return Math.max(toMs(t.scheduledAt), toMs(t.stepStartAt), toMs(t.startAt));
}

