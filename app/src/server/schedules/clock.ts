import { Temporal } from "@js-temporal/polyfill";
import type { scheduleRevision } from "../db/schema/schedule.ts";
import { bad, value } from "../tasks/validation.ts";

export type Revision = typeof scheduleRevision.$inferSelect;
export const HOUR = 3600000;
export const DAY = 24 * HOUR;
export const SWEEP_CLOCK_SKEW_MS = 60_000;
export function jstDate(now: Date) {
  return new Date(now.getTime() + 9 * HOUR).toISOString().slice(0, 10);
}
export function dayStart(date: string) {
  const start = Date.parse(date + "T00:00:00+09:00");
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    !Number.isFinite(start) ||
    jstDate(new Date(start)) !== date
  )
    bad("日本時間の日付を YYYY-MM-DD 形式で指定してください。");
  return start;
}
export function sweepDateStatus(raw: unknown, now = new Date()) {
  const date = value(raw, 10);
  dayStart(date);
  const current = jstDate(now);
  const maxDate = jstDate(new Date(now.getTime() + SWEEP_CLOCK_SKEW_MS));
  if (date > maxDate) bad();
  return { date, today: date >= current };
}
export function timeZone(name: string) {
  if (/^[+-]/.test(name)) bad();
  try {
    return new Intl.DateTimeFormat("en", { timeZone: name }).resolvedOptions()
      .timeZone;
  } catch {
    bad("IANA タイムゾーンを指定してください。");
  }
}

type Timing = Pick<Revision,"effectiveAt"|"timeZone"|"enabled"|"frequency"|"monthDay"|"weekdayMask"|"minute"|"hour"|"isoWeekday">;
type Slot<T> = { at: number; revision: T };
const localDate = (ms: number, zone: string) =>
  Temporal.Instant.fromEpochMilliseconds(ms)
    .toZonedDateTimeISO(zone)
    .toPlainDate();

function* eligibleDates(from: Temporal.PlainDate, until: Temporal.PlainDate, monthDay: number | null) {
  if (monthDay === null) {
    for (let date = from; Temporal.PlainDate.compare(date, until) <= 0; date = date.add({ days: 1 }))
      yield date;
    return;
  }
  // Monthly rules need only one candidate per month, including next-run lookahead.
  for (let month = from.with({ day: 1 }); Temporal.PlainDate.compare(month, until) <= 0; month = month.add({ months: 1 })) {
    const day = monthDay === 0 ? month.daysInMonth : monthDay;
    if (day > month.daysInMonth) continue;
    const date = month.with({ day });
    if (Temporal.PlainDate.compare(date, from) >= 0 && Temporal.PlainDate.compare(date, until) <= 0)
      yield date;
  }
}

// Enumerate wall times within each revision's half-open interval. On a fold,
// only hourly rules use both instants.
function candidates<T extends Timing>(revisions: T[], start: number, end: number) {
  const result: Slot<T>[] = [];
  for (const [index, r] of revisions.entries()) {
    if (!r.enabled) continue;
    const from = Math.max(start, r.effectiveAt.getTime());
    const until = Math.min(
      end,
      revisions[index + 1]?.effectiveAt.getTime() ?? end,
    );
    if (from >= until) continue;
    const last = localDate(until - 1, r.timeZone);
    for (const date of eligibleDates(localDate(from, r.timeZone), last, r.monthDay)) {
      if (r.isoWeekday !== null && r.isoWeekday !== date.dayOfWeek) continue;
      if (r.weekdayMask !== null && (r.weekdayMask & (1 << (date.dayOfWeek - 1))) === 0) continue;
      for (let hour = r.hour ?? 0; hour <= (r.hour ?? 23); hour++) {
        const wall = date.toPlainDateTime({ hour, minute: r.minute });
        const early = wall.toZonedDateTime(r.timeZone, {
          disambiguation: "earlier",
        });
        if (!early.toPlainDateTime().equals(wall)) continue;
        const times = [early.epochMilliseconds];
        if (r.frequency === "hourly") {
          const late = wall.toZonedDateTime(r.timeZone, {
            disambiguation: "later",
          });
          if (!late.equals(early)) times.push(late.epochMilliseconds);
        }
        for (const at of times)
          if (at >= from && at < until) result.push({ at, revision: r });
      }
    }
  }
  return result.sort((a, b) => a.at - b.at);
}

// Look across midnight and revisions. Only a chain of candidates separated
// by less than an hour can affect the first accepted occurrence.
export function occurrences<T extends Timing>(revisions: T[], start: number, end: number) {
  const slots = candidates(revisions, start, end);
  if (!slots.length) return [];
  let first = slots[0].at;
  while (true) {
    const prior = candidates(revisions, first - HOUR + 1, first);
    if (!prior.length) break;
    slots.unshift(...prior);
    first = prior[0].at;
  }
  const accepted: Slot<T>[] = [];
  let previous = -Infinity;
  for (const slot of slots) {
    if (slot.at - previous < HOUR) continue;
    previous = slot.at;
    if (slot.at >= start) accepted.push(slot);
  }
  return accepted;
}

export function nextRun(revisions: Timing[], now: Date) {
  const last = revisions.at(-1)!;
  if (!last.enabled) return null;
  // Monthly dates may skip short months and non-existent local times.
  const horizon = last.monthDay !== null ? 153 * DAY
    : last.weekdayMask !== null ? 16 * DAY
    : { hourly: 4 * HOUR, daily: 3 * DAY, weekly: 16 * DAY }[last.frequency];
  const start = now.getTime() + 1;
  const next = occurrences(revisions, start, start + horizon)[0];
  return next ? new Date(next.at) : null;
}

// Only name a skipped month between now and the next occurrence.
export function skippedMonth(r: Timing, now: Date, next: Date | null) {
  if (!next || !r.monthDay || r.monthDay < 29) return null;
  const previous = localDate(+next,r.timeZone).with({day:1}).subtract({months:1});
  const start = localDate(+now,r.timeZone).with({day:1});
  return Temporal.PlainDate.compare(previous,start) >= 0 && previous.daysInMonth < r.monthDay
    ? previous.month : null;
}

// Compute the earliest UTC start timestamp for a workflow step anchored to the
// parent occurrence's local date in the schedule's IANA time zone.
export function resolveStepStartAt(
  parentScheduledAtMs: number,
  zone: string,
  stepStart: { day_offset: number; hour?: number; minute?: number },
): Date {
  const targetDate = localDate(parentScheduledAtMs, zone).add({
    days: stepStart.day_offset,
  });
  const wall = targetDate.toPlainDateTime({
    hour: stepStart.hour ?? 0,
    minute: stepStart.minute ?? 0,
  });
  const resolvedMs = wall.toZonedDateTime(zone, { disambiguation: "compatible" }).epochMilliseconds;
  return new Date(Math.max(resolvedMs, parentScheduledAtMs));
}
