export const WORKDAY_WEEKDAYS = [1, 2, 3, 4, 5] as const;
export const WORKDAY_WEEKDAY_MASK = 31;
export const ALL_WEEKDAYS_MASK = 127;

export function weekdaysToMask(days: readonly number[]) {
  let mask = 0;
  for (const day of days) mask |= 1 << (day - 1);
  return mask;
}

export function maskToWeekdays(mask: number) {
  const days: number[] = [];
  for (let day = 1; day <= 7; day++) {
    if (mask & (1 << (day - 1))) days.push(day);
  }
  return days;
}

export const MAX_STEP_DAY_OFFSET = 30;

export type ScheduleStepStart = {
  day_offset: number;
  hour?: number | undefined;
  minute?: number | undefined;
};

export type TaskWorkflow = {
  steps: string[];
  step_agent_ids?: (string | null)[] | undefined;
  step_starts?: (ScheduleStepStart | null)[] | undefined;
};

export type ScheduleRuleTiming = {
  frequency: "hourly" | "daily" | "weekdays" | "weekly" | "monthly";
  hour: number | null;
  minute: number;
};

export function stepStartOffsetMinutes(start: ScheduleStepStart): number {
  return start.day_offset * 1440 + (start.hour ?? 0) * 60 + (start.minute ?? 0);
}

export function parentMinOffsetMinutes(timing: ScheduleRuleTiming): number {
  return timing.frequency === "hourly"
    ? 23 * 60 + timing.minute
    : (timing.hour ?? 0) * 60 + timing.minute;
}

export function validateStepStarts(
  stepStarts: readonly (ScheduleStepStart | null)[] | undefined,
  timing?: ScheduleRuleTiming,
): string | null {
  if (!stepStarts?.length) return null;
  const minParent = timing ? parentMinOffsetMinutes(timing) : null;
  let prevIndex: number | null = null;
  let prevMinutes = -1;
  for (let i = 0; i < stepStarts.length; i++) {
    const entry = stepStarts[i];
    if (!entry) continue;
    const cur = stepStartOffsetMinutes(entry);
    if (minParent !== null && cur < minParent) {
      return timing?.frequency === "hourly"
        ? `子タスク ${i + 1} の開始時刻は毎時予定の当日最終回以降（翌日以降など）を指定してください。`
        : `子タスク ${i + 1} の開始時刻は親の予定時刻以降を指定してください。`;
    }
    if (prevIndex !== null && cur < prevMinutes) {
      return `子タスク ${i + 1} の開始時刻は子タスク ${prevIndex + 1} 以降を指定してください。`;
    }
    prevIndex = i;
    prevMinutes = cur;
  }
  return null;
}
